//! Metadata editing (#39). Edits are stored as overrides next to the indexed metadata and
//! applied when the library is listed, so rescans and Calibre updates never overwrite them and
//! "Reset to original" just drops them. EPUB files are never rewritten. A custom cover is kept
//! as `<key>.custom.jpg` beside the generated thumbnail.

use std::path::Path;

use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

use crate::library::{CoverDir, LibraryBook, write_thumbnail};
use crate::store::Store;

#[derive(Serialize, Deserialize, Debug, Default, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Overrides {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub author: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub series: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub series_index: Option<f64>,
    /// A custom cover was set.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub cover: bool,
}

impl Overrides {
    pub fn parse(json: Option<&str>) -> Self {
        json.and_then(|j| serde_json::from_str(j).ok())
            .unwrap_or_default()
    }

    pub fn is_empty(&self) -> bool {
        *self == Self::default()
    }

    /// Apply to a listed book (edited values win; an empty series override clears the series).
    pub fn apply(&self, b: &mut LibraryBook) {
        if let Some(t) = &self.title {
            b.title = Some(t.clone());
        }
        if let Some(a) = &self.author {
            b.author = Some(a.clone());
        }
        if let Some(s) = &self.series {
            b.series = (!s.is_empty()).then(|| s.clone());
            b.series_index = self.series_index;
        }
        if self.cover {
            b.has_cover = true;
        }
        b.edited = !self.is_empty();
    }
}

/// Text fields from the edit form: blank means "use the book's own value".
#[derive(Deserialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct EditFields {
    pub title: Option<String>,
    pub author: Option<String>,
    /// Some("") removes the series.
    pub series: Option<String>,
    pub series_index: Option<f64>,
}

fn clean(s: Option<String>) -> Option<String> {
    s.map(|v| v.trim().to_owned()).filter(|v| !v.is_empty())
}

impl Store {
    pub fn overrides(&self, key: &str) -> rusqlite::Result<Overrides> {
        let json: Option<Option<String>> = self
            .conn()
            .query_row("SELECT overrides FROM books WHERE key = ?1", [key], |r| {
                r.get(0)
            })
            .optional()?;
        Ok(Overrides::parse(json.flatten().as_deref()))
    }

    pub fn set_overrides(&self, key: &str, o: &Overrides) -> rusqlite::Result<()> {
        let json = (!o.is_empty()).then(|| serde_json::to_string(o).unwrap_or_default());
        self.conn().execute(
            "UPDATE books SET overrides = ?2 WHERE key = ?1",
            params![key, json],
        )?;
        Ok(())
    }

    pub fn edit(&self, key: &str, f: EditFields) -> rusqlite::Result<()> {
        let mut o = self.overrides(key)?;
        o.title = clean(f.title);
        o.author = clean(f.author);
        o.series = f.series.map(|s| s.trim().to_owned());
        o.series_index = o
            .series
            .as_ref()
            .filter(|s| !s.is_empty())
            .and(f.series_index);
        self.set_overrides(key, &o)
    }
}

pub(crate) fn custom_cover(dir: &Path, key: &str) -> std::path::PathBuf {
    dir.join(format!("{key}.custom.jpg"))
}

fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

#[tauri::command]
pub fn book_edit(key: String, fields: EditFields, store: State<'_, Store>) -> Result<(), String> {
    store.edit(&key, fields).map_err(err)
}

/// Drop every edit, including a custom cover. Off the main thread (`async`): it deletes a file.
#[tauri::command(async)]
pub fn book_edit_reset<R: tauri::Runtime>(
    app: AppHandle<R>,
    key: String,
    store: State<'_, Store>,
) -> Result<(), String> {
    let dir = app.state::<CoverDir>().0.clone();
    let _ = std::fs::remove_file(custom_cover(&dir, &key));
    app.state::<crate::tint::TintCache>().forget(&key);
    store
        .set_overrides(&key, &Overrides::default())
        .map_err(err)
}

/// Set a custom cover from image bytes (a picked file or an Open Library image). Decoding runs
/// on the blocking pool, not the main thread.
#[tauri::command]
pub async fn book_set_cover<R: tauri::Runtime>(
    app: AppHandle<R>,
    key: String,
    bytes: Vec<u8>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || set_cover(&app, &key, &bytes))
        .await
        .map_err(err)?
}

fn set_cover<R: tauri::Runtime>(app: &AppHandle<R>, key: &str, bytes: &[u8]) -> Result<(), String> {
    if !key.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("bad key".into());
    }
    let dir = app.state::<CoverDir>().0.clone();
    if !write_thumbnail(bytes, &custom_cover(&dir, key)) {
        return Err("That image couldn't be read.".into());
    }
    app.state::<crate::tint::TintCache>().forget(key);
    let store = app.state::<Store>();
    let mut o = store.overrides(key).map_err(err)?;
    o.cover = true;
    store.set_overrides(key, &o).map_err(err)
}

/// Set a custom cover from an image file the user picked. The file is read here, so its bytes
/// never cross the IPC bridge. Decoding runs on the blocking pool, not the main thread.
#[tauri::command]
pub async fn book_set_cover_file<R: tauri::Runtime>(
    app: AppHandle<R>,
    key: String,
    path: String,
) -> Result<(), String> {
    let temp = app.path().temp_dir().ok();
    let cache = app.path().cache_dir().ok();
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "android")]
        let (source, staged_by_us) = if path.starts_with("content://") {
            let stage = temp
                .as_deref()
                .or(cache.as_deref())
                .ok_or_else(|| "Could not access temporary storage for cover.".to_string())?;
            let local = crate::android_bridge::copy_content_uri(&path, &stage.join("cover"))?;
            (std::path::PathBuf::from(local), true)
        } else {
            (crate::import::path_from_picker(&path), false)
        };
        #[cfg(not(target_os = "android"))]
        let (source, staged_by_us) = (crate::import::path_from_picker(&path), false);

        let scratch = temp.as_deref().or(cache.as_deref());
        let res = read_image_file_with_scratch(&source, scratch)
            .and_then(|bytes| set_cover(&app, &key, &bytes));
        let in_scratch = staged_by_us
            || temp
                .as_deref()
                .is_some_and(|d| crate::import::is_inside(&source, d))
            || cache
                .as_deref()
                .is_some_and(|d| crate::import::is_inside(&source, d));
        if in_scratch {
            let _ = std::fs::remove_file(&source);
        }
        res
    })
    .await
    .map_err(err)?
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ImageKind {
    Standard,
    Heif,
}

fn sniff_image_bytes(head: &[u8]) -> Option<ImageKind> {
    if head.starts_with(&[0xFF, 0xD8, 0xFF])
        || head.starts_with(&[0x89, 0x50, 0x4E, 0x47])
        || head.starts_with(b"GIF8")
        || (head.len() >= 12 && &head[0..4] == b"RIFF" && &head[8..12] == b"WEBP")
    {
        return Some(ImageKind::Standard);
    }
    if head.len() >= 12 && &head[4..8] == b"ftyp" {
        let brand = &head[8..12];
        if matches!(brand, b"heic" | b"heix" | b"mif1" | b"msf1") {
            return Some(ImageKind::Heif);
        }
    }
    None
}

fn is_heic(path: &Path) -> bool {
    path.extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("heic") || e.eq_ignore_ascii_case("heif"))
}

fn unsupported_image_err() -> String {
    if cfg!(any(target_os = "ios", target_os = "android")) {
        "Choose a JPEG, PNG, WebP, GIF or HEIC image.".into()
    } else {
        "Choose a JPEG, PNG, WebP or GIF image.".into()
    }
}

#[cfg_attr(not(test), allow(dead_code))]
fn read_image_file(path: &Path) -> Result<Vec<u8>, String> {
    read_image_file_with_scratch(path, None)
}

fn read_image_file_with_scratch(
    path: &Path,
    #[cfg_attr(not(target_os = "android"), allow(unused_variables))] scratch_dir: Option<&Path>,
) -> Result<Vec<u8>, String> {
    let allow_heic = cfg!(any(target_os = "ios", target_os = "android"));
    let has_ext = path.extension().is_some();
    let heic_ext = is_heic(path);
    if has_ext {
        let ok = (allow_heic && heic_ext)
            || path.extension().is_some_and(|e| {
                ["jpg", "jpeg", "png", "webp", "gif"]
                    .iter()
                    .any(|x| e.eq_ignore_ascii_case(x))
            });
        if !ok {
            return Err(unsupported_image_err());
        }
    }
    let md = std::fs::metadata(path).map_err(err)?;
    if md.len() > 32 * 1024 * 1024 {
        return Err("That image is too large.".into());
    }
    let bytes = std::fs::read(path).map_err(err)?;
    let sniffed = sniff_image_bytes(&bytes);
    if !has_ext {
        let valid = match sniffed {
            Some(ImageKind::Standard) => true,
            Some(ImageKind::Heif) => allow_heic,
            None => false,
        };
        if !valid {
            return Err(unsupported_image_err());
        }
    }
    let is_heif = allow_heic && (heic_ext || sniffed == Some(ImageKind::Heif));
    #[cfg(target_os = "ios")]
    if is_heif {
        return heic_to_jpeg(&bytes);
    }
    #[cfg(target_os = "android")]
    if is_heif {
        let dir = scratch_dir
            .or_else(|| path.parent())
            .unwrap_or_else(|| Path::new("."));
        let out_jpg = dir.join(format!("chiba-heic-{}.jpg", crate::store::now()));
        return crate::android_bridge::decode_image_to_jpeg(path, &out_jpg);
    }
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    let _ = is_heif;
    Ok(bytes)
}

#[cfg(target_os = "ios")]
fn heic_to_jpeg(bytes: &[u8]) -> Result<Vec<u8>, String> {
    use std::ffi::c_void;
    use std::ptr;

    type CFTypeRef = *const c_void;
    type CFMutableDataRef = *mut c_void;
    type CFIndex = isize;

    const K_CF_STRING_ENCODING_UTF8: u32 = 0x0800_0100;

    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        fn CFRelease(cf: CFTypeRef);
        fn CFDataCreate(allocator: CFTypeRef, bytes: *const u8, length: CFIndex) -> CFTypeRef;
        fn CFDataCreateMutable(allocator: CFTypeRef, capacity: CFIndex) -> CFMutableDataRef;
        fn CFDataGetLength(the_data: CFTypeRef) -> CFIndex;
        fn CFDataGetBytePtr(the_data: CFTypeRef) -> *const u8;
        fn CFStringCreateWithBytes(
            alloc: CFTypeRef,
            bytes: *const u8,
            num_bytes: CFIndex,
            encoding: u32,
            is_external_representation: u8,
        ) -> CFTypeRef;
    }

    #[link(name = "ImageIO", kind = "framework")]
    unsafe extern "C" {
        fn CGImageSourceCreateWithData(data: CFTypeRef, options: CFTypeRef) -> CFTypeRef;
        fn CGImageSourceCreateImageAtIndex(
            isrc: CFTypeRef,
            index: usize,
            options: CFTypeRef,
        ) -> CFTypeRef;
        fn CGImageDestinationCreateWithData(
            data: CFMutableDataRef,
            image_type: CFTypeRef,
            count: usize,
            options: CFTypeRef,
        ) -> *mut c_void;
        fn CGImageDestinationAddImage(idst: *mut c_void, image: CFTypeRef, properties: CFTypeRef);
        fn CGImageDestinationFinalize(idst: *mut c_void) -> bool;
    }

    struct CfGuard(CFTypeRef);
    impl Drop for CfGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe { CFRelease(self.0) };
            }
        }
    }

    let len = CFIndex::try_from(bytes.len()).map_err(|_| "That image is too large.")?;
    let src_data = CfGuard(unsafe { CFDataCreate(ptr::null(), bytes.as_ptr(), len) });
    if src_data.0.is_null() {
        return Err("That image couldn't be read.".into());
    }
    let source = CfGuard(unsafe { CGImageSourceCreateWithData(src_data.0, ptr::null()) });
    if source.0.is_null() {
        return Err("That image couldn't be read.".into());
    }
    let image = CfGuard(unsafe { CGImageSourceCreateImageAtIndex(source.0, 0, ptr::null()) });
    if image.0.is_null() {
        return Err("That image couldn't be read.".into());
    }
    let uti_bytes = b"public.jpeg";
    let jpeg_uti = CfGuard(unsafe {
        CFStringCreateWithBytes(
            ptr::null(),
            uti_bytes.as_ptr(),
            uti_bytes.len() as CFIndex,
            K_CF_STRING_ENCODING_UTF8,
            0,
        )
    });
    if jpeg_uti.0.is_null() {
        return Err("That image couldn't be converted.".into());
    }
    let dst_data = CfGuard(unsafe { CFDataCreateMutable(ptr::null(), 0) }.cast_const());
    if dst_data.0.is_null() {
        return Err("That image couldn't be converted.".into());
    }
    let dest_ptr = unsafe {
        CGImageDestinationCreateWithData(dst_data.0.cast_mut(), jpeg_uti.0, 1, ptr::null())
    };
    let dest = CfGuard(dest_ptr.cast_const());
    if dest.0.is_null() {
        return Err("That image couldn't be converted.".into());
    }
    unsafe { CGImageDestinationAddImage(dest_ptr, image.0, ptr::null()) };
    if !unsafe { CGImageDestinationFinalize(dest_ptr) } {
        return Err("That image couldn't be converted.".into());
    }
    let out_len = unsafe { CFDataGetLength(dst_data.0) };
    let out_ptr = unsafe { CFDataGetBytePtr(dst_data.0) };
    if out_len <= 0 || out_ptr.is_null() {
        return Err("That image couldn't be converted.".into());
    }
    Ok(unsafe { std::slice::from_raw_parts(out_ptr, out_len as usize) }.to_vec())
}

/// The cover to serve: a custom cover if set, else the generated thumbnail.
pub fn cover_path(dir: &Path, key: &str) -> std::path::PathBuf {
    let custom = custom_cover(dir, key);
    if custom.is_file() {
        custom
    } else {
        dir.join(format!("{key}.jpg"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::{EpubMeta, Indexed};

    #[test]
    fn edits_survive_rescans_and_reset_cleanly() {
        let store = Store::in_memory();
        let meta = EpubMeta {
            title: Some("wizard_v2_final".into()),
            authors: vec!["U. Le Guin".into()],
            ..Default::default()
        };
        let indexed = Indexed {
            key: "ab12".into(),
            path: "C:/b/w.epub".into(),
            meta: meta.clone(),
            has_cover: false,
            size: 1,
            mtime: 1,
            folder_id: None,
        };
        store.upsert_indexed(&indexed).unwrap();
        store
            .edit(
                "ab12",
                EditFields {
                    title: Some(" A Wizard of Earthsea ".into()),
                    author: Some("".into()),
                    series: Some("Earthsea".into()),
                    series_index: Some(1.0),
                },
            )
            .unwrap();
        let book = || store.library().unwrap().remove(0);
        let b = book();
        assert_eq!(b.title.as_deref(), Some("A Wizard of Earthsea"));
        assert_eq!(
            b.author.as_deref(),
            Some("U. Le Guin"),
            "blank keeps the book's own"
        );
        assert_eq!(b.series.as_deref(), Some("Earthsea"));
        assert!(b.edited);

        // A rescan rewrites indexed metadata, but the edit still wins.
        store
            .upsert_indexed(&Indexed {
                mtime: 2,
                ..indexed
            })
            .unwrap();
        assert_eq!(book().title.as_deref(), Some("A Wizard of Earthsea"));

        // Removing a series.
        store
            .edit(
                "ab12",
                EditFields {
                    series: Some("".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(book().series, None);

        store.set_overrides("ab12", &Overrides::default()).unwrap();
        let b = book();
        assert_eq!(b.title.as_deref(), Some("wizard_v2_final"));
        assert!(!b.edited);
    }

    #[test]
    fn custom_covers_win_and_only_images_are_read() {
        let dir = std::env::temp_dir().join(format!("chiba-edit-{}", crate::store::now()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("ab.jpg"), b"gen").unwrap();
        assert_eq!(cover_path(&dir, "ab"), dir.join("ab.jpg"));
        std::fs::write(dir.join("ab.custom.jpg"), b"mine").unwrap();
        assert_eq!(cover_path(&dir, "ab"), dir.join("ab.custom.jpg"));
        std::fs::write(dir.join("notes.txt"), b"x").unwrap();
        assert!(read_image_file(&dir.join("notes.txt")).is_err());
        let cover_src = dir.join("My Cover.png");
        std::fs::write(&cover_src, b"pngbytes").unwrap();
        let url = format!("file://{}", cover_src.to_string_lossy().replace(' ', "%20"));
        assert_eq!(
            read_image_file(&crate::import::path_from_picker(&url)).unwrap(),
            b"pngbytes"
        );
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn extensionless_images_and_heif_sniff_by_magic_bytes() {
        let dir = std::env::temp_dir().join(format!("chiba-edit-magic-{}", crate::store::now()));
        std::fs::create_dir_all(&dir).unwrap();

        let jpg = dir.join("saf-item-1");
        std::fs::write(&jpg, [0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10]).unwrap();
        assert_eq!(
            read_image_file(&jpg).unwrap(),
            [0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10]
        );

        let png = dir.join("saf-item-2");
        std::fs::write(&png, [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]).unwrap();
        assert_eq!(
            read_image_file(&png).unwrap(),
            [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]
        );

        let gif = dir.join("saf-item-3");
        std::fs::write(&gif, b"GIF89a\x01\x00").unwrap();
        assert_eq!(read_image_file(&gif).unwrap(), b"GIF89a\x01\x00");

        let webp = dir.join("saf-item-4");
        std::fs::write(&webp, b"RIFF\x24\x00\x00\x00WEBP").unwrap();
        assert_eq!(read_image_file(&webp).unwrap(), b"RIFF\x24\x00\x00\x00WEBP");

        let unknown = dir.join("saf-item-5");
        std::fs::write(&unknown, b"not an image").unwrap();
        assert!(read_image_file(&unknown).is_err());

        for brand in [b"heic", b"heix", b"mif1", b"msf1"] {
            let mut hdr = b"\x00\x00\x00\x18ftyp".to_vec();
            hdr.extend_from_slice(brand);
            assert_eq!(sniff_image_bytes(&hdr), Some(ImageKind::Heif));
        }
        assert_eq!(sniff_image_bytes(b"\x00\x00\x00\x18ftypmp42"), None);

        std::fs::remove_dir_all(dir).ok();
    }
}
