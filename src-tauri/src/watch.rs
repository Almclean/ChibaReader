//! Live library folders (#33): each folder is watched recursively, and a burst of changes
//! (debounced) triggers a rescan of that folder. Rescans skip unchanged files, so this stays
//! cheap even for large libraries; a change during a scan queues one more scan.

use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;
use std::time::Duration;

use notify_debouncer_mini::notify::{RecommendedWatcher, RecursiveMode};
use notify_debouncer_mini::{DebounceEventResult, Debouncer, new_debouncer};
use tauri::{AppHandle, Manager};

use crate::library::{Folder, spawn_scan};

/// Quiet period after the last change before rescanning (copying a book writes many events).
const DEBOUNCE: Duration = Duration::from_millis(1500);

#[derive(Default)]
pub struct Watchers(Mutex<HashMap<i64, Debouncer<RecommendedWatcher>>>);

/// Changes that can affect the library: EPUB files, folders (moves and renames), and Calibre's
/// database. Thumbnail caches and other files are ignored.
fn relevant(path: &Path) -> bool {
    match path.extension() {
        Some(ext) => {
            ext.eq_ignore_ascii_case("epub")
                || ext.eq_ignore_ascii_case("pdf")
                || ext.eq_ignore_ascii_case("db")
        }
        None => true,
    }
}

pub fn watch<R: tauri::Runtime>(app: &AppHandle<R>, folder: &Folder) {
    let handle = app.clone();
    let target = folder.clone();
    let debouncer = new_debouncer(DEBOUNCE, move |res: DebounceEventResult| {
        if let Ok(events) = res
            && events.iter().any(|e| relevant(&e.path))
        {
            spawn_scan(&handle, target.clone());
        }
    });
    let Ok(mut debouncer) = debouncer else {
        return;
    };
    if debouncer
        .watcher()
        .watch(Path::new(&folder.path), RecursiveMode::Recursive)
        .is_ok()
    {
        app.state::<Watchers>()
            .0
            .lock()
            .unwrap()
            .insert(folder.id, debouncer);
    }
}

pub fn unwatch<R: tauri::Runtime>(app: &AppHandle<R>, id: i64) {
    app.state::<Watchers>().0.lock().unwrap().remove(&id);
}

#[cfg(test)]
mod tests {
    use super::relevant;
    use std::path::Path;

    #[test]
    fn debounced_watcher_reports_a_new_book() {
        use notify_debouncer_mini::notify::RecursiveMode;
        let dir = std::env::temp_dir().join(format!("chiba-watch-{}", crate::store::now()));
        std::fs::create_dir_all(&dir).unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        let mut d = notify_debouncer_mini::new_debouncer(
            std::time::Duration::from_millis(300),
            move |res: notify_debouncer_mini::DebounceEventResult| {
                let _ = tx.send(res.map(|evs| evs.into_iter().map(|e| e.path).collect::<Vec<_>>()));
            },
        )
        .unwrap();
        d.watcher().watch(&dir, RecursiveMode::Recursive).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(200));
        std::fs::write(dir.join("new.epub"), b"PK").unwrap();
        let got = rx.recv_timeout(std::time::Duration::from_secs(5));
        std::fs::remove_dir_all(&dir).ok();
        let paths = got.expect("an event within 5 s").expect("no watch error");
        assert!(paths.iter().any(|p| relevant(p)), "{paths:?}");
    }

    #[test]
    fn only_library_changes_trigger_a_rescan() {
        assert!(relevant(Path::new("C:/books/New Book.EPUB")));
        assert!(relevant(Path::new("C:/books/Author/Title (12)")));
        assert!(relevant(Path::new("C:/calibre/metadata.db")));
        assert!(!relevant(Path::new("C:/books/cover.jpg")));
        assert!(!relevant(Path::new("C:/books/notes.txt")));
    }
}
