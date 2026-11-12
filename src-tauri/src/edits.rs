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
    tauri::async_runtime::spawn_blocking(move || set_cover(&app, &key, &read_image_file(&path)?))
        .await
        .map_err(err)?
}

fn read_image_file(path: &str) -> Result<Vec<u8>, String> {
    let p = Path::new(path);
    let ok = p.extension().is_some_and(|e| {
        ["jpg", "jpeg", "png", "webp", "gif"]
            .iter()
            .any(|x| e.eq_ignore_ascii_case(x))
    });
    if !ok {
        return Err("Choose a JPEG, PNG, WebP or GIF image.".into());
    }
    let md = std::fs::metadata(p).map_err(err)?;
    if md.len() > 32 * 1024 * 1024 {
        return Err("That image is too large.".into());
    }
    std::fs::read(p).map_err(err)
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
        assert!(read_image_file(&dir.join("notes.txt").to_string_lossy()).is_err());
        std::fs::remove_dir_all(dir).ok();
    }
}
