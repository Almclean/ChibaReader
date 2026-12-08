//! Importing books (iPad): the iOS sandbox has no library folders to read in place. The document
//! picker hands over a temporary copy of each file; it is copied to `<app data>/books` and that
//! copy is indexed and read. Files are named by content fingerprint, so importing a book twice
//! is harmless and its position and annotations keep the identity they have on desktop.

use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::library::{CoverDir, index_file, read_epub};
use crate::store::{Store, fingerprint};

/// Where imported books are kept: `<app data>/books`.
pub struct ImportDir(pub PathBuf);

#[derive(Serialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    /// The app's own copy of each book that was imported.
    pub paths: Vec<String>,
    /// One message per file that could not be imported.
    pub errors: Vec<String>,
    /// True when importing stopped at the free-tier library limit on iOS.
    #[serde(default)]
    pub limit_reached: bool,
}

/// The iOS picker returns `file://` URLs, percent-encoded; desktop dialogs return plain paths.
pub(crate) fn path_from_picker(picked: &str) -> PathBuf {
    match picked.strip_prefix("file://") {
        Some(rest) => PathBuf::from(crate::books::percent_decode(rest)),
        None => PathBuf::from(picked),
    }
}

/// Validate a book file and return `(fingerprint_key, ext)` without copying it yet.
fn validate_and_fingerprint(source: &Path) -> Result<(String, &'static str), String> {
    let name = source
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "book.epub".into());
    let ext = if crate::pdf::looks_like_pdf(source).unwrap_or(false) {
        crate::pdf::read_pdf_meta(source)
            .map_err(|e| format!("“{name}” is not a readable PDF: {e}"))?;
        "pdf"
    } else {
        read_epub(source).map_err(|e| format!("“{name}” is not a readable EPUB: {e}"))?;
        "epub"
    };
    let key = fingerprint(source).map_err(|e| format!("Could not read “{name}”: {e}"))?;
    Ok((key, ext))
}

/// Copy one validated EPUB or PDF into `dir` under its fingerprint and return the copy's path.
/// The copy goes through a temporary name, so an interrupted import never leaves a truncated book behind.
fn copy_validated(source: &Path, dir: &Path, key: &str, ext: &str) -> Result<PathBuf, String> {
    let name = source
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "book.epub".into());
    let dest = dir.join(format!("{key}.{ext}"));
    if !dest.is_file() {
        let failed = |e: std::io::Error| format!("Could not import “{name}”: {e}");
        std::fs::create_dir_all(dir).map_err(failed)?;
        let partial = dir.join(format!("{key}.partial"));
        std::fs::copy(source, &partial).map_err(failed)?;
        std::fs::rename(&partial, &dest).map_err(failed)?;
    }
    Ok(dest)
}

#[cfg(test)]
fn import_copy(source: &Path, dir: &Path) -> Result<PathBuf, String> {
    let (key, ext) = validate_and_fingerprint(source)?;
    copy_validated(source, dir, &key, ext)
}

/// Whether `path` is inside `dir`, comparing real paths (iOS reports `/var` for `/private/var`).
pub(crate) fn is_inside(path: &Path, dir: &Path) -> bool {
    match (std::fs::canonicalize(path), std::fs::canonicalize(dir)) {
        (Ok(path), Ok(dir)) => path.starts_with(dir),
        _ => false,
    }
}

impl Store {
    /// iOS can move the app's container when the app is updated, which breaks stored absolute
    /// paths. Point every book whose file has gone at its imported copy, when there is one.
    pub fn rebase_imported(&self, dir: &Path) -> rusqlite::Result<usize> {
        let rows: Vec<(String, String)> = {
            let conn = self.conn();
            let mut stmt = conn.prepare("SELECT key, path FROM books")?;
            stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
                .collect::<Result<_, _>>()?
        };
        // Stat outside the lock, then repoint in one transaction.
        let moved: Vec<(String, PathBuf)> = rows
            .into_iter()
            .filter_map(|(key, path)| {
                if Path::new(&path).is_file() {
                    return None;
                }
                ["epub", "pdf"]
                    .into_iter()
                    .map(|ext| dir.join(format!("{key}.{ext}")))
                    .find(|copy| copy.is_file())
                    .map(|copy| (key, copy))
            })
            .collect();
        if moved.is_empty() {
            return Ok(0);
        }
        let conn = self.conn();
        let tx = conn.unchecked_transaction()?;
        for (key, copy) in &moved {
            tx.execute(
                "UPDATE books SET path = ?1 WHERE key = ?2",
                rusqlite::params![copy.to_string_lossy(), key],
            )?;
        }
        tx.commit()?;
        Ok(moved.len())
    }

    /// Forget a book: its library row, shelf places and annotations.
    pub fn delete_book(&self, key: &str) -> rusqlite::Result<()> {
        let conn = self.conn();
        let tx = conn.unchecked_transaction()?;
        for table in ["shelf_books", "annotations", "books"] {
            tx.execute(&format!("DELETE FROM {table} WHERE key = ?1"), [key])?;
        }
        tx.commit()
    }
}

/// Book keys are hex content fingerprints, which makes them safe to build file names from.
fn is_book_key(key: &str) -> bool {
    !key.is_empty() && key.chars().all(|c| c.is_ascii_hexdigit())
}

/// Remove the app's own copy of a book and its covers. Files that are already gone are fine.
fn remove_book_files(import_dir: &Path, covers: &Path, key: &str) {
    for ext in ["epub", "pdf"] {
        let _ = std::fs::remove_file(import_dir.join(format!("{key}.{ext}")));
    }
    remove_covers(covers, key);
}

/// Remove a book's generated and custom covers.
pub(crate) fn remove_covers(covers: &Path, key: &str) {
    for file in [
        covers.join(format!("{key}.jpg")),
        crate::edits::custom_cover(covers, key),
    ] {
        let _ = std::fs::remove_file(file);
    }
}

/// Whether this platform imports books instead of reading folders in place.
#[tauri::command]
pub fn library_uses_import() -> bool {
    cfg!(mobile)
}

/// Import the picked files and index them, so they are on the shelves when this returns.
#[tauri::command]
pub async fn library_import<R: tauri::Runtime>(
    app: AppHandle<R>,
    paths: Vec<String>,
) -> Result<ImportResult, String> {
    tauri::async_runtime::spawn_blocking(move || import_paths(&app, &paths))
        .await
        .map_err(|e| e.to_string())
}

/// Import a file handed over as bytes (a drag from another app).
#[tauri::command]
pub async fn library_import_data<R: tauri::Runtime>(
    app: AppHandle<R>,
    request: tauri::ipc::Request<'_>,
) -> Result<ImportResult, String> {
    let bytes = crate::annotations::request_bytes(request.body())
        .map_err(|_| "The dropped file could not be read.".to_string())?;
    let temp = app.path().temp_dir().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let ext = if crate::pdf::looks_like_pdf_bytes(&bytes) {
            "pdf"
        } else {
            "epub"
        };
        let path = temp.join(format!("dropped-{}.{ext}", crate::store::now()));
        std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
        let res = import_paths(&app, &[path.to_string_lossy().into_owned()]);
        let _ = std::fs::remove_file(&path);
        Ok(res)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn import_paths_with_limit(
    store: &Store,
    dir: &Path,
    covers: &Path,
    temp: Option<&Path>,
    paths: &[String],
    free_limit: Option<usize>,
) -> ImportResult {
    let mut result = ImportResult::default();
    for picked in paths {
        let source = path_from_picker(picked);
        let (key, ext) = match validate_and_fingerprint(&source) {
            Ok(validated) => validated,
            Err(e) => {
                result.errors.push(e);
                continue;
            }
        };
        if let Some(limit) = free_limit {
            let already_active = store.has_active_book(&key).unwrap_or(false);
            let active_count = store.active_book_count().unwrap_or(0);
            if !already_active && active_count >= limit {
                result.limit_reached = true;
                if temp.is_some_and(|t| is_inside(&source, t)) {
                    let _ = std::fs::remove_file(&source);
                }
                break;
            }
        }
        match copy_validated(&source, dir, &key, ext) {
            Ok(copy) => {
                index_file(store, covers, None, &copy);
                result.paths.push(copy.to_string_lossy().into_owned());
                // The picker's temporary copy is ours to clean up; a file anywhere else is not.
                if temp.is_some_and(|t| is_inside(&source, t)) {
                    let _ = std::fs::remove_file(&source);
                }
            }
            Err(e) => result.errors.push(e),
        }
    }
    result
}

/// Copy books into app storage and index them, so they are on the shelves when this returns.
fn import_paths<R: tauri::Runtime>(app: &AppHandle<R>, paths: &[String]) -> ImportResult {
    let dir = app.state::<ImportDir>().0.clone();
    let covers = app.state::<CoverDir>().0.clone();
    let store = app.state::<Store>();
    let temp = app.path().temp_dir().ok();
    let free_limit = if cfg!(target_os = "ios") && !crate::pro::is_pro() {
        Some(crate::pro::FREE_BOOK_LIMIT)
    } else {
        None
    };

    #[cfg(target_os = "android")]
    let (resolved_paths, staged_files, copy_errors): (
        std::borrow::Cow<'_, [String]>,
        Vec<String>,
        Vec<String>,
    ) = {
        let staging_dir = temp
            .clone()
            .or_else(|| app.path().cache_dir().ok())
            .map(|d| d.join("picked"));
        let mut resolved = Vec::with_capacity(paths.len());
        let mut staged = Vec::new();
        let mut errors = Vec::new();
        for picked in paths {
            if picked.starts_with("content://") {
                if let Some(stage) = staging_dir.as_deref() {
                    match crate::android_bridge::copy_content_uri(picked, stage) {
                        Ok(local) => {
                            staged.push(local.clone());
                            resolved.push(local);
                        }
                        Err(e) => errors.push(format!("Could not import “{picked}”: {e}")),
                    }
                } else {
                    errors.push("Could not access temporary storage for import.".into());
                }
            } else {
                resolved.push(picked.clone());
            }
        }
        (std::borrow::Cow::Owned(resolved), staged, errors)
    };
    #[cfg(not(target_os = "android"))]
    let resolved_paths = std::borrow::Cow::Borrowed(paths);

    let result = import_paths_with_limit(
        &store,
        &dir,
        &covers,
        temp.as_deref(),
        &resolved_paths,
        free_limit,
    );

    #[cfg(target_os = "android")]
    let result = {
        for staged in staged_files {
            let _ = std::fs::remove_file(staged);
        }
        let mut result = result;
        if !copy_errors.is_empty() {
            let mut combined = copy_errors;
            combined.append(&mut result.errors);
            result.errors = combined;
        }
        result
    };

    crate::search::kick(app);
    result
}

/// Mobile: a book opened from another app (iOS Inbox or Android `openIntent` inbox copy),
/// imported into app storage and opened like one picked inside the app.
#[cfg(mobile)]
pub fn open_from_system_paths<R: tauri::Runtime>(app: &AppHandle<R>, paths: Vec<String>) {
    use tauri::Emitter;
    if paths.is_empty() {
        return;
    }
    let guard = app.state::<crate::books::PendingOpen>().begin_import();
    let app = app.clone();
    let inbox_dir = app.path().cache_dir().ok().map(|d| d.join("inbox"));
    tauri::async_runtime::spawn_blocking(move || {
        let result = import_paths(&app, &paths);
        for path in &paths {
            let p = Path::new(path);
            if cfg!(target_os = "ios") || inbox_dir.as_deref().is_some_and(|dir| is_inside(p, dir))
            {
                let _ = std::fs::remove_file(p);
            }
        }
        if result.limit_reached {
            crate::pro::present_paywall();
        }
        if let Some(copy) = result.paths.last() {
            // Queued for initial_book in case the window isn't listening yet, before waking waiters.
            guard.finish(Some(copy.clone()));
            let _ = app.emit(crate::OPEN_FILE_EVENT, copy.clone());
        } else {
            drop(guard);
        }
    });
}

/// iPad: a book opened from another app. iOS puts a copy in the app's Inbox, which is imported and
/// opened like one picked inside the app.
#[cfg(target_os = "ios")]
pub fn open_from_system<R: tauri::Runtime>(app: &AppHandle<R>, urls: &[tauri::Url]) {
    let paths: Vec<String> = urls
        .iter()
        .filter_map(|u| u.to_file_path().ok())
        .filter(|p| crate::pdf::is_book_ext(p))
        .map(|p| p.to_string_lossy().into_owned())
        .collect();
    open_from_system_paths(app, paths);
}

/// Delete an imported book for good. Only for platforms that import: a desktop library reads the
/// user's own files, which the app must never remove.
#[tauri::command]
pub async fn library_delete_book<R: tauri::Runtime>(
    app: AppHandle<R>,
    key: String,
) -> Result<(), String> {
    if !cfg!(mobile) {
        return Err("Books can only be deleted on mobile devices.".into());
    }
    if !is_book_key(&key) {
        return Err("That book could not be identified.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<Store>()
            .delete_book(&key)
            .map_err(|e| e.to_string())?;
        let dir = app.state::<ImportDir>().0.clone();
        let covers = app.state::<CoverDir>().0.clone();
        remove_book_files(&dir, &covers, &key);
        app.state::<crate::search::Search>()
            .remove_book(&key)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::tests::write_epub;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("chiba-import-{name}-{}", crate::store::now()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn picker_urls_and_plain_paths_become_paths() {
        assert_eq!(
            path_from_picker("file:///tmp/Inbox/A%20Book.epub"),
            PathBuf::from("/tmp/Inbox/A Book.epub")
        );
        assert_eq!(
            path_from_picker("/tmp/A%20Book.epub"),
            PathBuf::from("/tmp/A%20Book.epub")
        );
    }

    #[test]
    fn import_is_named_by_fingerprint_and_repeatable() {
        let root = temp_dir("copy");
        let source = root.join("Some Book.epub");
        write_epub(&source, "Some Book", None);
        let dir = root.join("books");
        let copy = import_copy(&source, &dir).unwrap();
        assert_eq!(
            copy,
            dir.join(format!("{}.epub", fingerprint(&source).unwrap()))
        );
        assert_eq!(import_copy(&source, &dir).unwrap(), copy);
        assert_eq!(
            std::fs::read_dir(&dir).unwrap().count(),
            1,
            "one copy, no leftovers"
        );
        assert_eq!(fingerprint(&copy).unwrap(), fingerprint(&source).unwrap());
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn import_refuses_files_that_are_not_epubs() {
        let root = temp_dir("bad");
        let source = root.join("notes.epub");
        std::fs::write(&source, b"not a zip").unwrap();
        let dir = root.join("books");
        let err = import_copy(&source, &dir).unwrap_err();
        assert!(err.contains("not a readable EPUB"), "{err}");
        assert!(!dir.exists(), "nothing was copied");
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn only_files_inside_the_directory_count_as_inside() {
        let root = temp_dir("inside");
        let inner = root.join("tmp");
        std::fs::create_dir_all(&inner).unwrap();
        let (a, b) = (inner.join("a.epub"), root.join("b.epub"));
        std::fs::write(&a, b"x").unwrap();
        std::fs::write(&b, b"x").unwrap();
        assert!(is_inside(&a, &inner));
        assert!(!is_inside(&b, &inner));
        assert!(!is_inside(&inner.join("missing.epub"), &inner));
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn only_hex_fingerprints_are_book_keys() {
        assert!(is_book_key("728e480b3bdefe76"));
        assert!(!is_book_key(""));
        assert!(!is_book_key("../../etc/passwd"));
        assert!(!is_book_key("ab/cd"));
    }

    #[test]
    fn delete_removes_only_that_book() {
        let store = Store::in_memory();
        store.record_open("aa", "/books/aa.epub", "A", "B").unwrap();
        store.record_open("bb", "/books/bb.epub", "C", "D").unwrap();
        {
            let conn = store.conn();
            conn.execute_batch(
                "INSERT INTO shelves (id, name, created_at) VALUES (1, 'S', 0);
                 INSERT INTO shelf_books (shelf_id, key, added_at) VALUES (1, 'aa', 0), (1, 'bb', 0);
                 INSERT INTO annotations (id, key, kind, cfi, created_at, updated_at)
                   VALUES ('1', 'aa', 'bookmark', 'x', 0, 0), ('2', 'bb', 'bookmark', 'y', 0, 0);",
            )
            .unwrap();
        }
        store.delete_book("aa").unwrap();
        let conn = store.conn();
        for table in ["books", "shelf_books", "annotations"] {
            let keys: Vec<String> = conn
                .prepare(&format!("SELECT key FROM {table}"))
                .unwrap()
                .query_map([], |r| r.get(0))
                .unwrap()
                .collect::<Result<_, _>>()
                .unwrap();
            assert_eq!(keys, ["bb"], "{table}");
        }
    }

    #[test]
    fn deleting_files_leaves_other_books_alone() {
        let root = temp_dir("delete");
        let (books, covers) = (root.join("books"), root.join("covers"));
        std::fs::create_dir_all(&books).unwrap();
        std::fs::create_dir_all(&covers).unwrap();
        for file in [
            books.join("aa.epub"),
            books.join("bb.epub"),
            covers.join("aa.jpg"),
            covers.join("aa.custom.jpg"),
            covers.join("bb.jpg"),
        ] {
            std::fs::write(file, b"x").unwrap();
        }
        remove_book_files(&books, &covers, "aa");
        remove_book_files(&books, &covers, "aa");
        assert!(!books.join("aa.epub").exists());
        assert!(!covers.join("aa.jpg").exists());
        assert!(!covers.join("aa.custom.jpg").exists());
        assert!(books.join("bb.epub").exists());
        assert!(covers.join("bb.jpg").exists());
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn rebase_repoints_only_books_whose_file_moved() {
        let root = temp_dir("rebase");
        let dir = root.join("books");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("moved.epub"), b"x").unwrap();
        let elsewhere = root.join("elsewhere.epub");
        std::fs::write(&elsewhere, b"x").unwrap();
        let store = Store::in_memory();
        let elsewhere = elsewhere.to_string_lossy().into_owned();
        store
            .record_open("moved", "/old/container/moved.epub", "A", "B")
            .unwrap();
        store.record_open("present", &elsewhere, "C", "D").unwrap();
        store
            .record_open("lost", "/old/container/lost.epub", "E", "F")
            .unwrap();
        assert_eq!(store.rebase_imported(&dir).unwrap(), 1);
        let path = |key: &str| {
            store
                .conn()
                .query_row("SELECT path FROM books WHERE key = ?1", [key], |r| {
                    r.get::<_, String>(0)
                })
                .unwrap()
        };
        assert_eq!(path("moved"), dir.join("moved.epub").to_string_lossy());
        assert_eq!(path("present"), elsewhere);
        assert_eq!(path("lost"), "/old/container/lost.epub");
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn free_tier_blocks_11th_book_and_delete_frees_slot() {
        let root = temp_dir("limit");
        let (src_dir, books, covers) = (root.join("src"), root.join("books"), root.join("covers"));
        std::fs::create_dir_all(&src_dir).unwrap();
        std::fs::create_dir_all(&covers).unwrap();
        let store = Store::in_memory();

        let sources: Vec<String> = (0..11)
            .map(|i| {
                let path = src_dir.join(format!("book-{i}.epub"));
                write_epub(&path, &format!("Book {i}"), None);
                path.to_string_lossy().into_owned()
            })
            .collect();

        // First 10 books import cleanly under the free cap.
        let first_ten =
            import_paths_with_limit(&store, &books, &covers, None, &sources[..10], Some(10));
        assert!(!first_ten.limit_reached);
        assert_eq!(first_ten.paths.len(), 10);
        assert_eq!(store.active_book_count().unwrap(), 10);

        // Re-importing an existing book does not trigger the cap.
        let dup = import_paths_with_limit(&store, &books, &covers, None, &sources[..1], Some(10));
        assert!(!dup.limit_reached);
        assert_eq!(store.active_book_count().unwrap(), 10);

        // Importing a new 11th book stops at the cap and flags limit_reached.
        let blocked =
            import_paths_with_limit(&store, &books, &covers, None, &sources[10..], Some(10));
        assert!(blocked.limit_reached);
        assert!(blocked.paths.is_empty());
        assert_eq!(store.active_book_count().unwrap(), 10);

        // Deleting one active book frees a slot so the 11th book can import.
        let deleted_key = fingerprint(Path::new(&first_ten.paths[0])).unwrap();
        store.delete_book(&deleted_key).unwrap();
        assert_eq!(store.active_book_count().unwrap(), 9);
        let after_delete =
            import_paths_with_limit(&store, &books, &covers, None, &sources[10..], Some(10));
        assert!(!after_delete.limit_reached);
        assert_eq!(after_delete.paths.len(), 1);
        assert_eq!(store.active_book_count().unwrap(), 10);

        // Pro tier (None limit) allows importing past the free limit.
        let extra = src_dir.join("book-pro.epub");
        write_epub(&extra, "Book Pro", None);
        let pro_res = import_paths_with_limit(
            &store,
            &books,
            &covers,
            None,
            &[extra.to_string_lossy().into_owned()],
            None,
        );
        assert!(!pro_res.limit_reached);
        assert_eq!(pro_res.paths.len(), 1);
        assert_eq!(store.active_book_count().unwrap(), 11);

        std::fs::remove_dir_all(root).ok();
    }
}
