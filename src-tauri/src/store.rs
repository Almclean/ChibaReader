//! Local library store (#16): reading positions, per-book settings, recent books and global
//! preferences, in SQLite under the app data directory. Books are identified by a content
//! fingerprint, so moving or renaming a file keeps its progress.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;
use sha2::{Digest, Sha256};

pub struct Store(Mutex<Connection>);

const SCHEMA_VERSION: i64 = 8;

impl Store {
    pub fn open(path: &Path) -> rusqlite::Result<Self> {
        let conn = Connection::open(path)?;
        let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        if version > 0 && version < SCHEMA_VERSION {
            // Rollback safety (#61): keep a copy of the library as the older version left it,
            // before changing its schema. One backup per schema version, replaced each time.
            let backup = path.with_extension(format!("v{version}.bak"));
            let _ = std::fs::remove_file(&backup);
            conn.execute("VACUUM INTO ?1", [backup.to_string_lossy()])?;
        }
        // WAL with synchronous=NORMAL: a scan writes thousands of rows, and the default rollback
        // journal with FULL syncs paid an fsync per row. Still safe against corruption; a power
        // cut can only lose the last few commits.
        conn.pragma_update_and_check(None, "journal_mode", "WAL", |r| r.get::<_, String>(0))?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        migrate(&conn)?;
        Ok(Self(Mutex::new(conn)))
    }

    #[cfg(test)]
    pub(crate) fn in_memory() -> Self {
        let conn = Connection::open_in_memory().unwrap();
        migrate(&conn).unwrap();
        Self(Mutex::new(conn))
    }

    pub(crate) fn conn(&self) -> std::sync::MutexGuard<'_, Connection> {
        self.0.lock().unwrap()
    }
}

fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if version < 1 {
        conn.execute_batch(
            "CREATE TABLE books (
                key TEXT PRIMARY KEY,
                path TEXT NOT NULL,
                title TEXT,
                author TEXT,
                cfi TEXT,
                fraction REAL NOT NULL DEFAULT 0,
                settings TEXT,
                added_at INTEGER NOT NULL,
                opened_at INTEGER NOT NULL
             );
             CREATE TABLE prefs (key TEXT PRIMARY KEY, value TEXT NOT NULL);",
        )?;
    }
    if version < 2 {
        // Library (#32): indexed metadata on the same rows that hold reading progress, so a
        // book found by a folder scan and a book opened from a file are one record. Books that
        // were indexed but never opened have opened_at = 0.
        conn.execute_batch(
            "ALTER TABLE books ADD COLUMN series TEXT;
             ALTER TABLE books ADD COLUMN series_index REAL;
             ALTER TABLE books ADD COLUMN language TEXT;
             ALTER TABLE books ADD COLUMN publisher TEXT;
             ALTER TABLE books ADD COLUMN description TEXT;
             ALTER TABLE books ADD COLUMN has_cover INTEGER NOT NULL DEFAULT 0;
             ALTER TABLE books ADD COLUMN size INTEGER;
             ALTER TABLE books ADD COLUMN mtime INTEGER;
             ALTER TABLE books ADD COLUMN folder_id INTEGER;
             ALTER TABLE books ADD COLUMN indexed_at INTEGER;
             CREATE INDEX books_path ON books(path);
             CREATE TABLE folders (
                id INTEGER PRIMARY KEY,
                path TEXT NOT NULL UNIQUE,
                added_at INTEGER NOT NULL
             );",
        )?;
    }
    if version < 3 {
        // Calibre import (#37): tags, comma-separated, for filters and smart shelves.
        conn.execute_batch("ALTER TABLE books ADD COLUMN tags TEXT;")?;
    }
    if version < 4 {
        // Shelves (#36): manual collections hold books; smart shelves hold a rule (JSON owned by
        // the frontend) and their books are computed live.
        conn.execute_batch(
            "CREATE TABLE shelves (
                id INTEGER PRIMARY KEY,
                name TEXT NOT NULL,
                rule TEXT,
                created_at INTEGER NOT NULL
             );
             CREATE TABLE shelf_books (
                shelf_id INTEGER NOT NULL REFERENCES shelves(id) ON DELETE CASCADE,
                key TEXT NOT NULL,
                added_at INTEGER NOT NULL,
                PRIMARY KEY (shelf_id, key)
             );",
        )?;
    }
    if version < 5 {
        // Metadata edits (#39): the user's changes, kept apart from indexed metadata so scans
        // and Calibre never overwrite them and they can be reset. JSON owned by library.rs.
        conn.execute_batch("ALTER TABLE books ADD COLUMN overrides TEXT;")?;
    }
    if version < 6 {
        // Full-text search (#38): the file mtime a book's text was last indexed at, so indexing
        // is incremental and resumes where it stopped.
        conn.execute_batch("ALTER TABLE books ADD COLUMN fts_mtime INTEGER;")?;
    }
    if version < 7 {
        // Annotations (#42): highlights (a CFI range), bookmarks (a CFI point) and notes. UUID ids
        // and updated_at timestamps keep them sync-ready (M8).
        conn.execute_batch(
            "CREATE TABLE annotations (
                id TEXT PRIMARY KEY,
                key TEXT NOT NULL,
                kind TEXT NOT NULL CHECK (kind IN ('highlight', 'bookmark')),
                cfi TEXT NOT NULL,
                color INTEGER NOT NULL DEFAULT 0,
                note TEXT,
                text TEXT,
                chapter TEXT,
                fraction REAL,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
             );
             CREATE INDEX annotations_key ON annotations(key);",
        )?;
    }
    if version < 8 {
        // Removing books (#136): a book removed from the library but not from disk. Scans keep
        // the mark, so the book stays off the shelves; its reading data stays for a restore.
        conn.execute_batch("ALTER TABLE books ADD COLUMN removed_at INTEGER;")?;
    }
    // Never lower it: an older build opening a newer library (after a rollback) must leave the
    // version alone, or the next upgrade would re-run migrations that already ran (#61).
    if version < SCHEMA_VERSION {
        conn.pragma_update(None, "user_version", SCHEMA_VERSION)?;
    }
    Ok(())
}

pub fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Content fingerprint: size plus the first and last 64 KiB. Cheap for 100 MB+ books and
/// stable across moves and renames.
pub fn fingerprint(path: &Path) -> std::io::Result<String> {
    const CHUNK: u64 = 64 * 1024;
    let mut file = File::open(path)?;
    let size = file.metadata()?.len();
    let mut hasher = Sha256::new();
    hasher.update(size.to_le_bytes());
    let mut buf = vec![0u8; CHUNK.min(size) as usize];
    file.read_exact(&mut buf)?;
    hasher.update(&buf);
    if size > CHUNK {
        let tail = CHUNK.min(size - CHUNK);
        file.seek(SeekFrom::End(-(tail as i64)))?;
        let mut buf = vec![0u8; tail as usize];
        file.read_exact(&mut buf)?;
        hasher.update(&buf);
    }
    Ok(hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect())
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SavedBook {
    pub cfi: Option<String>,
    pub fraction: f64,
    /// Per-book settings as a JSON string owned by the frontend.
    pub settings: Option<String>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RecentBook {
    pub key: String,
    pub path: String,
    pub title: Option<String>,
    pub author: Option<String>,
    pub fraction: f64,
    pub opened_at: i64,
    pub exists: bool,
}

impl Store {
    /// What was saved for a book in earlier sessions, if anything. Read-only: a book only
    /// joins the library once it has actually opened (`record_open`).
    pub fn saved(&self, key: &str) -> rusqlite::Result<Option<SavedBook>> {
        self.conn()
            .query_row(
                "SELECT cfi, fraction, settings FROM books WHERE key = ?1",
                [key],
                |r| {
                    Ok(SavedBook {
                        cfi: r.get(0)?,
                        fraction: r.get(1)?,
                        settings: r.get(2)?,
                    })
                },
            )
            .optional()
            .map(|saved| saved.filter(|s| s.cfi.is_some() || s.settings.is_some()))
    }

    pub fn save_progress(&self, key: &str, cfi: &str, fraction: f64) -> rusqlite::Result<()> {
        self.conn().execute(
            "UPDATE books SET cfi = ?2, fraction = ?3 WHERE key = ?1",
            params![key, cfi, fraction.clamp(0.0, 1.0)],
        )?;
        Ok(())
    }

    /// Record a successful open: adds the book or updates its path (it may have moved),
    /// metadata and last-opened time. Opening a removed book's file puts it back (#136).
    pub fn record_open(
        &self,
        key: &str,
        path: &str,
        title: &str,
        author: &str,
    ) -> rusqlite::Result<()> {
        self.conn().execute(
            "INSERT INTO books (key, path, title, author, added_at, opened_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?5)
             ON CONFLICT(key) DO UPDATE SET path = excluded.path, title = excluded.title,
               author = excluded.author, opened_at = excluded.opened_at, removed_at = NULL",
            params![key, path, title, author, now()],
        )?;
        Ok(())
    }

    pub fn save_settings(&self, key: &str, settings: &str) -> rusqlite::Result<()> {
        self.conn().execute(
            "UPDATE books SET settings = ?2 WHERE key = ?1",
            params![key, settings],
        )?;
        Ok(())
    }

    pub fn active_book_count(&self) -> rusqlite::Result<usize> {
        let count: i64 = self.conn().query_row(
            "SELECT COUNT(*) FROM books WHERE removed_at IS NULL",
            [],
            |r| r.get(0),
        )?;
        Ok(count.max(0) as usize)
    }

    pub fn has_active_book(&self, key: &str) -> rusqlite::Result<bool> {
        let found: Option<i64> = self
            .conn()
            .query_row(
                "SELECT 1 FROM books WHERE key = ?1 AND removed_at IS NULL LIMIT 1",
                [key],
                |r| r.get(0),
            )
            .optional()?;
        Ok(found.is_some())
    }

    pub fn recent(&self, limit: u32) -> rusqlite::Result<Vec<RecentBook>> {
        let mut books: Vec<RecentBook> = {
            let conn = self.conn();
            let mut stmt = conn.prepare(
                "SELECT key, path, title, author, fraction, opened_at FROM books
                 WHERE opened_at > 0 AND removed_at IS NULL ORDER BY opened_at DESC LIMIT ?1",
            )?;
            stmt.query_map([limit], |r| {
                Ok(RecentBook {
                    key: r.get(0)?,
                    path: r.get(1)?,
                    title: r.get(2)?,
                    author: r.get(3)?,
                    fraction: r.get(4)?,
                    opened_at: r.get(5)?,
                    exists: false,
                })
            })?
            .collect::<Result<_, _>>()?
        };
        // Files are checked after the lock is released: a slow or sleeping drive must not hold
        // up every other store call.
        for b in &mut books {
            b.exists = Path::new(&b.path).is_file();
        }
        Ok(books)
    }

    pub fn pref(&self, key: &str) -> rusqlite::Result<Option<String>> {
        self.conn()
            .query_row("SELECT value FROM prefs WHERE key = ?1", [key], |r| {
                r.get(0)
            })
            .optional()
    }

    pub fn set_pref(&self, key: &str, value: &str) -> rusqlite::Result<()> {
        self.conn().execute(
            "INSERT INTO prefs (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn upgrades_back_up_the_library_first_and_never_lower_the_version() {
        let dir = std::env::temp_dir().join(format!("chiba-store-{}", now()));
        std::fs::create_dir_all(&dir).unwrap();
        let db = dir.join("library.db");
        // A library as version 6 left it (before annotations and removed books).
        drop(Store::open(&db).unwrap());
        {
            let conn = Connection::open(&db).unwrap();
            conn.execute_batch(
                "DROP TABLE annotations; ALTER TABLE books DROP COLUMN removed_at;
                 PRAGMA user_version = 6;",
            )
            .unwrap();
        }
        let store = Store::open(&db).unwrap();
        assert!(
            dir.join("library.v6.bak").exists(),
            "backup before migrating"
        );
        let version: i64 = store
            .conn()
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(version, SCHEMA_VERSION);
        let mode: String = store
            .conn()
            .query_row("PRAGMA journal_mode", [], |r| r.get(0))
            .unwrap();
        assert_eq!(mode, "wal");
        drop(store);

        // A newer build's library opened by this one (a rollback): left as it is.
        {
            let conn = Connection::open(&db).unwrap();
            conn.pragma_update(None, "user_version", SCHEMA_VERSION + 1)
                .unwrap();
        }
        let store = Store::open(&db).unwrap();
        let version: i64 = store
            .conn()
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(version, SCHEMA_VERSION + 1);
        drop(store);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn progress_survives_a_move() {
        let store = Store::in_memory();
        assert_eq!(store.saved("k1").unwrap(), None);
        store
            .record_open("k1", "C:/a/book.epub", "Moby-Dick", "Herman Melville")
            .unwrap();
        store
            .save_progress("k1", "epubcfi(/6/4!/4/2)", 0.42)
            .unwrap();
        let saved = store.saved("k1").unwrap().unwrap();
        assert_eq!(saved.cfi.as_deref(), Some("epubcfi(/6/4!/4/2)"));
        assert!((saved.fraction - 0.42).abs() < 1e-9);
        store
            .record_open(
                "k1",
                "D:/moved/renamed.epub",
                "Moby-Dick",
                "Herman Melville",
            )
            .unwrap();
        let recent = store.recent(10).unwrap();
        assert_eq!(recent.len(), 1);
        assert_eq!(recent[0].path, "D:/moved/renamed.epub");
        assert_eq!(recent[0].title.as_deref(), Some("Moby-Dick"));
    }

    #[test]
    fn unopened_books_are_not_listed() {
        let store = Store::in_memory();
        assert_eq!(store.saved("never-opened").unwrap(), None);
        store.save_progress("never-opened", "x", 0.5).unwrap();
        assert!(store.recent(10).unwrap().is_empty());
    }

    #[test]
    fn prefs_and_settings_round_trip() {
        let store = Store::in_memory();
        assert_eq!(store.pref("theme").unwrap(), None);
        store.set_pref("theme", "\"vellum\"").unwrap();
        store.set_pref("theme", "\"archivist\"").unwrap();
        assert_eq!(
            store.pref("theme").unwrap().as_deref(),
            Some("\"archivist\"")
        );
        store.record_open("k2", "x.epub", "X", "").unwrap();
        store.save_settings("k2", "{\"fontSize\":20}").unwrap();
        let saved = store.saved("k2").unwrap().unwrap();
        assert_eq!(saved.settings.as_deref(), Some("{\"fontSize\":20}"));
    }

    #[test]
    fn fingerprint_ignores_name_and_detects_content() {
        let dir = std::env::temp_dir().join(format!("chiba-fp-{}", now()));
        std::fs::create_dir_all(&dir).unwrap();
        let write = |name: &str, bytes: &[u8]| {
            let p = dir.join(name);
            File::create(&p).unwrap().write_all(bytes).unwrap();
            p
        };
        let big: Vec<u8> = (0..200_000u32).map(|i| (i % 251) as u8).collect();
        let a = fingerprint(&write("a.epub", &big)).unwrap();
        let b = fingerprint(&write("renamed.epub", &big)).unwrap();
        let mut changed = big.clone();
        *changed.last_mut().unwrap() ^= 1;
        let c = fingerprint(&write("c.epub", &changed)).unwrap();
        let small = fingerprint(&write("small.epub", b"PK\x03\x04tiny")).unwrap();
        assert_eq!(a, b);
        assert_ne!(a, c);
        assert_eq!(small.len(), 64);
        std::fs::remove_dir_all(dir).ok();
    }
}
