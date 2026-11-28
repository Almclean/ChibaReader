//! Removing books from a desktop library (#136). A desktop library reads the reader's own files in
//! place, so there are two ways to remove a book:
//!
//! - **From the library only.** The file stays where it is and the book is marked removed, so
//!   folder scans and the watcher don't bring it back. Its position, highlights and notes are kept
//!   in case it is restored (from Settings, or by opening its file directly).
//! - **Move the file to the Recycle Bin / Trash.** The system bin keeps it recoverable; the book's
//!   library row, shelf places, highlights, notes and covers are forgotten.
//!
//! The commands take a book key only. The file to delete is the one the library holds for that
//! key, never a path from the page.

use std::path::{Path, PathBuf};

use rusqlite::OptionalExtension;
use tauri::{AppHandle, Manager};

use crate::library::CoverDir;
use crate::store::{Store, now};

impl Store {
    /// Hide a book from the library, keeping its reading data. Returns false for an unknown key.
    pub fn remove_from_library(&self, key: &str) -> rusqlite::Result<bool> {
        // Its text leaves the search index; clearing fts_mtime re-indexes it if it comes back.
        let changed = self.conn().execute(
            "UPDATE books SET removed_at = ?2, fts_mtime = NULL WHERE key = ?1",
            rusqlite::params![key, now()],
        )?;
        Ok(changed > 0)
    }

    pub fn removed_count(&self) -> rusqlite::Result<i64> {
        self.conn().query_row(
            "SELECT COUNT(*) FROM books WHERE removed_at IS NOT NULL",
            [],
            |r| r.get(0),
        )
    }

    /// Put every removed book back on the shelves. Returns how many came back.
    pub fn restore_removed(&self) -> rusqlite::Result<usize> {
        self.conn().execute(
            "UPDATE books SET removed_at = NULL WHERE removed_at IS NOT NULL",
            [],
        )
    }

    /// The file the library holds for a book.
    pub fn book_path(&self, key: &str) -> rusqlite::Result<Option<PathBuf>> {
        self.conn()
            .query_row("SELECT path FROM books WHERE key = ?1", [key], |r| {
                r.get::<_, String>(0)
            })
            .optional()
            .map(|p| p.map(PathBuf::from))
    }
}

/// Only EPUB files the library knows are ever sent to the bin.
fn deletable(path: &Path) -> Result<(), String> {
    let epub = path
        .extension()
        .is_some_and(|x| x.eq_ignore_ascii_case("epub"));
    if !epub || !path.is_file() {
        return Err("The book's file could not be found.".into());
    }
    Ok(())
}

#[cfg(desktop)]
fn move_to_trash(path: &Path) -> Result<(), String> {
    #[cfg_attr(not(target_os = "macos"), allow(unused_mut))]
    let mut trash = trash::TrashContext::default();
    // Finder's method needs permission to control Finder; the system call doesn't.
    #[cfg(target_os = "macos")]
    {
        use trash::macos::{DeleteMethod, TrashContextExtMacos};
        trash.set_delete_method(DeleteMethod::NsFileManager);
    }
    trash.delete(path).map_err(|e| e.to_string())?;
    // Windows skips (rather than erases) a file that can't go to the Recycle Bin, such as one on
    // a network drive. Make sure it really went.
    if path.exists() {
        return Err("The file could not be moved to the bin, so it was left where it is.".into());
    }
    Ok(())
}

#[cfg(mobile)]
fn move_to_trash(_path: &Path) -> Result<(), String> {
    Err("Use Delete Book on this device.".into())
}

/// Forget a book whose file has gone to the bin: its row, shelves, annotations, covers and text.
fn forget<R: tauri::Runtime>(app: &AppHandle<R>, key: &str) -> Result<(), String> {
    app.state::<Store>()
        .delete_book(key)
        .map_err(|e| e.to_string())?;
    let covers = &app.state::<CoverDir>().0;
    crate::import::remove_covers(covers, key);
    app.state::<crate::search::Search>()
        .remove_book(key)
        .map_err(|e| e.to_string())
}

/// Remove a book from the library, and with `delete_file`, move its file to the system bin.
#[tauri::command]
pub async fn library_remove_book<R: tauri::Runtime>(
    app: AppHandle<R>,
    key: String,
    delete_file: bool,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let store = app.state::<Store>();
        if delete_file {
            let path = store
                .book_path(&key)
                .map_err(|e| e.to_string())?
                .ok_or("That book is not in the library.")?;
            deletable(&path)?;
            move_to_trash(&path)?;
            return forget(&app, &key);
        }
        if !store.remove_from_library(&key).map_err(|e| e.to_string())? {
            return Err("That book is not in the library.".into());
        }
        // Not fatal: a stale index entry is dropped from results, and rebuilt on restore.
        let _ = app.state::<crate::search::Search>().remove_book(&key);
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

// Store calls run off the main thread (`async`), so a busy store lock can't freeze the window.

#[tauri::command(async)]
pub fn library_removed_count(store: tauri::State<'_, Store>) -> Result<i64, String> {
    store.removed_count().map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn library_restore_removed(store: tauri::State<'_, Store>) -> Result<usize, String> {
    store.restore_removed().map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::tests::write_epub;
    use crate::library::{Indexed, read_epub};

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("chiba-remove-{name}-{}", now()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// Index a book the way a folder scan does, and return its key.
    fn index(store: &Store, path: &Path) -> String {
        let key = crate::store::fingerprint(path).unwrap();
        let (meta, _) = read_epub(path).unwrap();
        let (size, mtime) = (std::fs::metadata(path).unwrap().len() as i64, 1);
        store
            .upsert_indexed(&Indexed {
                key: key.clone(),
                path: path.to_string_lossy().into_owned(),
                meta,
                has_cover: false,
                size,
                mtime,
                folder_id: Some(1),
            })
            .unwrap();
        key
    }

    fn keys(store: &Store) -> Vec<String> {
        store
            .library()
            .unwrap()
            .into_iter()
            .map(|b| b.key)
            .collect()
    }

    #[test]
    fn removed_books_stay_hidden_until_restored() {
        let dir = temp_dir("hide");
        let path = dir.join("A Book.epub");
        write_epub(&path, "A Book", None);
        let store = Store::in_memory();
        let key = index(&store, &path);
        let p = path.to_string_lossy().into_owned();
        store.record_open(&key, &p, "A Book", "Someone").unwrap();
        store.fts_done(&[(key.clone(), 1)]).unwrap();

        assert!(store.remove_from_library(&key).unwrap());
        assert!(keys(&store).is_empty(), "hidden from the library");
        assert!(
            store.recent(10).unwrap().is_empty(),
            "hidden from recent books"
        );
        assert!(
            store.fts_todo(10).unwrap().is_empty(),
            "not re-indexed for search"
        );
        assert_eq!(store.fts_counts().unwrap(), (0, 0), "not counted by search");
        assert_eq!(store.removed_count().unwrap(), 1);
        assert!(path.is_file(), "the file is left alone");

        // A rescan finds the file again: it stays removed.
        index(&store, &path);
        assert!(keys(&store).is_empty(), "a rescan doesn't bring it back");

        assert_eq!(store.restore_removed().unwrap(), 1);
        assert_eq!(keys(&store), vec![key.clone()]);
        assert_eq!(
            store.recent(10).unwrap().len(),
            1,
            "its reading history is kept"
        );
        assert_eq!(
            store.fts_todo(10).unwrap().len(),
            1,
            "its text is indexed again"
        );
        assert_eq!(store.removed_count().unwrap(), 0);
    }

    #[test]
    fn opening_a_removed_book_restores_it() {
        let dir = temp_dir("open");
        let path = dir.join("A Book.epub");
        write_epub(&path, "A Book", None);
        let store = Store::in_memory();
        let key = index(&store, &path);
        store.remove_from_library(&key).unwrap();
        store
            .record_open(&key, &path.to_string_lossy(), "A Book", "Someone")
            .unwrap();
        assert_eq!(keys(&store), vec![key]);
    }

    #[test]
    fn unknown_books_are_not_removed() {
        let store = Store::in_memory();
        assert!(!store.remove_from_library("abc").unwrap());
        assert_eq!(store.book_path("abc").unwrap(), None);
    }

    #[test]
    fn only_epub_files_that_exist_can_go_to_the_bin() {
        let dir = temp_dir("deletable");
        let epub = dir.join("A Book.epub");
        write_epub(&epub, "A Book", None);
        let other = dir.join("notes.txt");
        std::fs::write(&other, "x").unwrap();
        assert!(deletable(&epub).is_ok());
        assert!(deletable(&other).is_err());
        assert!(deletable(&dir.join("gone.epub")).is_err());
        assert!(deletable(&dir).is_err());
    }

    /// Leaves a small EPUB in the system bin, and CI runners may have no bin, so it runs on
    /// request: `cargo test -- --ignored moving_to_the_bin`.
    #[cfg(desktop)]
    #[test]
    #[ignore = "puts a file in the system bin"]
    fn moving_to_the_bin_removes_the_file() {
        let dir = temp_dir("trash");
        let epub = dir.join("Throwaway.epub");
        write_epub(&epub, "Throwaway", None);
        move_to_trash(&epub).unwrap();
        assert!(!epub.exists());
    }
}
