//! Cover-derived ambient tint (#31): the dominant colour of a book's cover, clamped so it can
//! only ever be a soft glow around the page (never on it). Computed from the cached thumbnail
//! and kept in memory.

use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;

use tauri::{AppHandle, Manager};

use crate::library::CoverDir;

#[derive(Default)]
pub struct TintCache(Mutex<HashMap<String, Option<String>>>);

fn rgb_to_hsl(r: f32, g: f32, b: f32) -> (f32, f32, f32) {
    let max = r.max(g).max(b);
    let min = r.min(g).min(b);
    let l = (max + min) / 2.0;
    let d = max - min;
    if d == 0.0 {
        return (0.0, 0.0, l);
    }
    let s = d / (1.0 - (2.0 * l - 1.0).abs());
    let h = if max == r {
        ((g - b) / d).rem_euclid(6.0)
    } else if max == g {
        (b - r) / d + 2.0
    } else {
        (r - g) / d + 4.0
    } * 60.0;
    (h, s, l)
}

fn hsl_to_hex(h: f32, s: f32, l: f32) -> String {
    let c = (1.0 - (2.0 * l - 1.0).abs()) * s;
    let x = c * (1.0 - ((h / 60.0).rem_euclid(2.0) - 1.0).abs());
    let m = l - c / 2.0;
    let (r, g, b) = match h as u32 {
        0..60 => (c, x, 0.0),
        60..120 => (x, c, 0.0),
        120..180 => (0.0, c, x),
        180..240 => (0.0, x, c),
        240..300 => (x, 0.0, c),
        _ => (c, 0.0, x),
    };
    let to = |v: f32| ((v + m) * 255.0).round().clamp(0.0, 255.0) as u8;
    format!("#{:02x}{:02x}{:02x}", to(r), to(g), to(b))
}

/// The cover's dominant colourful hue, clamped to a soft, mid-lightness tint. None for covers
/// that are essentially grey, black or white.
pub fn dominant_tint(img: &image::DynamicImage) -> Option<String> {
    let small = img
        .resize_exact(24, 24, image::imageops::FilterType::Triangle)
        .to_rgb8();
    // 12 hue bins, weighted by saturation, ignoring near-greys and near-black/white.
    let mut bins = [(0.0f32, 0.0f32, 0.0f32, 0.0f32); 12];
    for p in small.pixels() {
        let (r, g, b) = (
            p[0] as f32 / 255.0,
            p[1] as f32 / 255.0,
            p[2] as f32 / 255.0,
        );
        let (h, s, l) = rgb_to_hsl(r, g, b);
        if s < 0.25 || !(0.15..=0.9).contains(&l) {
            continue;
        }
        let bin = &mut bins[((h / 30.0) as usize).min(11)];
        let w = s * (1.0 - (l - 0.5).abs());
        bin.0 += w;
        bin.1 += r * w;
        bin.2 += g * w;
        bin.3 += b * w;
    }
    let (w, r, g, b) = bins.into_iter().max_by(|a, b| a.0.total_cmp(&b.0))?;
    // At least ~3% of the cover must carry the colour.
    if w < 24.0 * 24.0 * 0.03 * 0.3 {
        return None;
    }
    let (h, s, l) = rgb_to_hsl(r / w, g / w, b / w);
    Some(hsl_to_hex(h, s.clamp(0.35, 0.75), l.clamp(0.45, 0.62)))
}

impl TintCache {
    /// Drop a book's tint after its cover changes.
    pub fn forget(&self, key: &str) {
        self.0.lock().unwrap().remove(key);
    }

    /// Drop every tint (after a scan rewrote thumbnails).
    pub fn clear(&self) {
        self.0.lock().unwrap().clear();
    }
}

/// Decodes the thumbnail, so it runs on the blocking pool rather than the main thread.
#[tauri::command]
pub async fn cover_tint<R: tauri::Runtime>(app: AppHandle<R>, key: String) -> Option<String> {
    if !key.chars().all(|c| c.is_ascii_hexdigit()) || key.is_empty() {
        return None;
    }
    if let Some(hit) = app.state::<TintCache>().0.lock().unwrap().get(&key) {
        return hit.clone();
    }
    tauri::async_runtime::spawn_blocking(move || {
        let dir = app.state::<CoverDir>().0.clone();
        let tint = std::fs::read(crate::edits::cover_path(Path::new(&dir), &key))
            .ok()
            .and_then(|bytes| crate::library::decode_limited(&bytes))
            .and_then(|img| dominant_tint(&img));
        app.state::<TintCache>()
            .0
            .lock()
            .unwrap()
            .insert(key, tint.clone());
        tint
    })
    .await
    .ok()
    .flatten()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn solid(r: u8, g: u8, b: u8) -> image::DynamicImage {
        image::DynamicImage::ImageRgb8(image::RgbImage::from_pixel(60, 90, image::Rgb([r, g, b])))
    }

    #[test]
    fn picks_the_cover_colour_and_clamps_it() {
        let red = dominant_tint(&solid(220, 20, 30)).unwrap();
        let (h, s, l) = {
            let p = |i: usize| u8::from_str_radix(&red[i..i + 2], 16).unwrap() as f32 / 255.0;
            rgb_to_hsl(p(1), p(3), p(5))
        };
        assert!(!(15.0..=345.0).contains(&h), "still red: {red}");
        assert!(s <= 0.76 && (0.44..=0.63).contains(&l), "clamped: {red}");
        assert_eq!(
            dominant_tint(&solid(128, 128, 128)),
            None,
            "grey covers give no tint"
        );
        assert_eq!(
            dominant_tint(&solid(5, 5, 8)),
            None,
            "near-black covers give no tint"
        );
    }

    #[test]
    fn colourful_detail_wins_over_a_neutral_background() {
        // Mostly off-white cover with a blue band.
        let mut img = image::RgbImage::from_pixel(60, 90, image::Rgb([240, 238, 232]));
        for y in 30..60 {
            for x in 0..60 {
                img.put_pixel(x, y, image::Rgb([30, 80, 200]));
            }
        }
        let tint = dominant_tint(&image::DynamicImage::ImageRgb8(img)).unwrap();
        let b = u8::from_str_radix(&tint[5..7], 16).unwrap();
        let r = u8::from_str_radix(&tint[1..3], 16).unwrap();
        assert!(b > r, "blue tint: {tint}");
    }
}
