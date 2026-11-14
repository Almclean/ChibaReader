//! Calibre libraries (#37). A library folder with Calibre's `metadata.db` at its root is a
//! Calibre library: after each scan, Calibre's curated metadata (title, authors in order,
//! series, tags) and its `cover.jpg` are laid over what the EPUB files themselves say.
//!
//! The database is opened read-only and never written; matching is by file path and books are
//! keyed by content fingerprint, so importing again changes nothing.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};

use rusqlite::{Connection, OpenFlags, OptionalExtension, params};

use crate::library::{ScanSlot, scan_workers, write_thumbnail};
use crate::store::Store;

pub const DB_NAME: &str = "metadata.db";

pub fn is_calibre_library(root: &Path) -> bool {
    root.join(DB_NAME).is_file()
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct CalibreBook {
    /// Absolute path of the EPUB file.
    pub path: PathBuf,
    pub title: String,
    pub authors: Vec<String>,
    pub series: Option<String>,
    pub series_index: Option<f64>,
    pub tags: Vec<String>,
    /// Calibre's own cover image, when it has one.
    pub cover: Option<PathBuf>,
}

/// Read the EPUB books of a Calibre library (other formats are ignored).
pub fn read_library(root: &Path) -> rusqlite::Result<Vec<CalibreBook>> {
    let conn = Connection::open_with_flags(
        root.join(DB_NAME),
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    let many = |sql: &str| -> rusqlite::Result<HashMap<i64, Vec<String>>> {
        let mut map: HashMap<i64, Vec<String>> = HashMap::new();
        let mut stmt = conn.prepare(sql)?;
        for row in stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))? {
            let (book, value) = row?;
            map.entry(book).or_default().push(value);
        }
        Ok(map)
    };
    // Authors in Calibre's order (link id order is insertion order).
    let authors = many(
        "SELECT l.book, a.name FROM books_authors_link l JOIN authors a ON a.id = l.author
         ORDER BY l.book, l.id",
    )?;
    let tags = many(
        "SELECT l.book, t.name FROM books_tags_link l JOIN tags t ON t.id = l.tag
         ORDER BY l.book, t.name",
    )?;
    let series =
        many("SELECT l.book, s.name FROM books_series_link l JOIN series s ON s.id = l.series")?;
    let mut stmt = conn.prepare(
        "SELECT b.id, b.title, b.path, b.series_index, b.has_cover, d.name
         FROM books b JOIN data d ON d.book = b.id AND d.format = 'EPUB'",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok((
            r.get::<_, i64>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, Option<f64>>(3)?,
            r.get::<_, Option<bool>>(4)?.unwrap_or(false),
            r.get::<_, String>(5)?,
        ))
    })?;
    let mut books = Vec::new();
    for row in rows {
        let (id, title, rel, index, has_cover, name) = row?;
        let dir = rel
            .split('/')
            .fold(root.to_path_buf(), |p, seg| p.join(seg));
        let series_name = series.get(&id).and_then(|s| s.first().cloned());
        books.push(CalibreBook {
            path: dir.join(format!("{name}.epub")),
            title,
            authors: authors.get(&id).cloned().unwrap_or_default(),
            series_index: series_name.as_ref().and(index),
            series: series_name,
            tags: tags.get(&id).cloned().unwrap_or_default(),
            cover: has_cover
                .then(|| dir.join("cover.jpg"))
                .filter(|p| p.is_file()),
        });
    }
    Ok(books)
}

/// An indexed book that a Calibre book matched.
pub struct Matched {
    pub key: String,
    pub has_cover: bool,
    /// When a scan last (re)indexed the file, in ms: it rewrote the thumbnail then.
    pub indexed_at: Option<i64>,
}

impl Store {
    /// Lay Calibre metadata over the indexed books (matched by path), in one transaction and
    /// only writing rows whose values differ. Returns the match for each book, in order.
    pub fn apply_calibre(&self, books: &[CalibreBook]) -> rusqlite::Result<Vec<Option<Matched>>> {
        let conn = self.conn();
        let tx = conn.unchecked_transaction()?;
        let mut out = Vec::with_capacity(books.len());
        {
            let mut select = tx.prepare(
                "SELECT key, title, author, series, series_index, tags, has_cover, indexed_at
                 FROM books WHERE path = ?1",
            )?;
            let mut update = tx.prepare(
                "UPDATE books SET title = ?2, author = ?3, series = ?4, series_index = ?5,
                   tags = ?6 WHERE key = ?1",
            )?;
            type Row = (
                String,
                Option<String>,
                Option<String>,
                Option<String>,
                Option<f64>,
                Option<String>,
                bool,
                Option<i64>,
            );
            for b in books {
                let row: Option<Row> = select
                    .query_row([b.path.to_string_lossy().as_ref()], |r| {
                        Ok((
                            r.get(0)?,
                            r.get(1)?,
                            r.get(2)?,
                            r.get(3)?,
                            r.get(4)?,
                            r.get(5)?,
                            r.get::<_, i64>(6)? != 0,
                            r.get(7)?,
                        ))
                    })
                    .optional()?;
                let Some((key, title, author, series, series_index, tags, has_cover, indexed_at)) =
                    row
                else {
                    out.push(None);
                    continue;
                };
                // No Calibre authors keeps the book's own.
                let new_author = if b.authors.is_empty() {
                    author.clone()
                } else {
                    Some(b.authors.join(" & "))
                };
                let new_tags = (!b.tags.is_empty()).then(|| b.tags.join(", "));
                let unchanged = title.as_deref() == Some(b.title.as_str())
                    && author == new_author
                    && series == b.series
                    && series_index == b.series_index
                    && tags == new_tags;
                if !unchanged {
                    update.execute(params![
                        key,
                        b.title,
                        new_author,
                        b.series,
                        b.series_index,
                        new_tags
                    ])?;
                }
                out.push(Some(Matched {
                    key,
                    has_cover,
                    indexed_at,
                }));
            }
        }
        tx.commit()?;
        Ok(out)
    }
}

fn modified_ms(path: &Path) -> Option<i64> {
    let t = std::fs::metadata(path).ok()?.modified().ok()?;
    Some(t.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis() as i64)
}

/// Whether a book's thumbnail must be cut from Calibre's cover again: it is missing, Calibre's
/// cover is newer, or a scan rewrote it from the EPUB's own cover since Calibre's was applied.
fn thumbnail_stale(thumb: &Path, cover: &Path, indexed_at: Option<i64>) -> bool {
    let Some(thumb_ms) = modified_ms(thumb) else {
        return true;
    };
    modified_ms(cover).is_none_or(|c| c > thumb_ms) || indexed_at.is_some_and(|i| thumb_ms <= i)
}

/// What applying a Calibre library did.
#[derive(Debug, Default, PartialEq)]
pub struct Applied {
    /// Indexed books that are in the Calibre library.
    pub matched: usize,
    /// Thumbnails rewritten from Calibre's covers.
    pub covers: usize,
}

/// Apply a Calibre library's metadata and covers to the books a scan indexed. Runs after every
/// scan, so unchanged books cost a SELECT and two stats: no writes, no image decoding.
pub fn apply(store: &Store, covers: &Path, root: &Path) -> rusqlite::Result<Applied> {
    let books = read_library(root)?;
    let matches = store.apply_calibre(&books)?;
    let mut applied = Applied::default();
    let mut jobs = Vec::new();
    for (book, m) in books.iter().zip(matches) {
        let Some(m) = m else { continue };
        applied.matched += 1;
        if let Some(cover) = &book.cover {
            jobs.push((cover.as_path(), m));
        }
    }
    // Covers are decoded without holding the store lock, on the scan's worker count; each holds
    // a scan slot so an overlay running beside other folders' scans stays inside the global cap.
    let written = AtomicUsize::new(0);
    let gained_cover = Mutex::new(Vec::new());
    if !jobs.is_empty() {
        let next = AtomicUsize::new(0);
        let workers = scan_workers().min(jobs.len());
        std::thread::scope(|s| {
            for _ in 0..workers {
                s.spawn(|| {
                    loop {
                        let i = next.fetch_add(1, Ordering::Relaxed);
                        let Some((cover, m)) = jobs.get(i) else { break };
                        let thumb = covers.join(format!("{}.jpg", m.key));
                        let ok = if thumbnail_stale(&thumb, cover, m.indexed_at) {
                            let slot = ScanSlot::acquire();
                            let ok = std::fs::read(cover)
                                .is_ok_and(|bytes| write_thumbnail(&bytes, &thumb));
                            drop(slot);
                            written.fetch_add(usize::from(ok), Ordering::Relaxed);
                            ok
                        } else {
                            true
                        };
                        if ok && !m.has_cover {
                            gained_cover.lock().unwrap().push(m.key.clone());
                        }
                    }
                });
            }
        });
    }
    applied.covers = written.into_inner();
    let gained_cover = gained_cover.into_inner().unwrap();
    if !gained_cover.is_empty() {
        let conn = store.conn();
        let tx = conn.unchecked_transaction()?;
        for key in &gained_cover {
            tx.execute("UPDATE books SET has_cover = 1 WHERE key = ?1", [key])?;
        }
        tx.commit()?;
    }
    Ok(applied)
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use crate::library::index_file;
    use crate::store::now;

    /// A minimal Calibre library: the tables and columns ChibaReader reads.
    pub fn make_library(root: &Path, epub: impl Fn(&Path, &str)) {
        make_library_with(root, 0, epub);
    }

    /// `make_library` plus `extra` more EPUB books, each with its own cover.
    pub fn make_library_with(root: &Path, extra: usize, epub: impl Fn(&Path, &str)) {
        let c = Connection::open(root.join(DB_NAME)).unwrap();
        c.execute_batch(
            "CREATE TABLE books (id INTEGER PRIMARY KEY, title TEXT, sort TEXT, path TEXT,
               series_index REAL, has_cover BOOL);
             CREATE TABLE authors (id INTEGER PRIMARY KEY, name TEXT);
             CREATE TABLE books_authors_link (id INTEGER PRIMARY KEY, book INTEGER, author INTEGER);
             CREATE TABLE series (id INTEGER PRIMARY KEY, name TEXT);
             CREATE TABLE books_series_link (id INTEGER PRIMARY KEY, book INTEGER, series INTEGER);
             CREATE TABLE tags (id INTEGER PRIMARY KEY, name TEXT);
             CREATE TABLE books_tags_link (id INTEGER PRIMARY KEY, book INTEGER, tag INTEGER);
             CREATE TABLE data (id INTEGER PRIMARY KEY, book INTEGER, format TEXT, name TEXT);
             INSERT INTO books VALUES (1, 'A Wizard of Earthsea', 'Wizard', 'Ursula K. Le Guin/A Wizard of Earthsea (1)', 1.0, 1);
             INSERT INTO books VALUES (2, 'Notes', 'Notes', 'Someone/Notes (2)', 1.0, 0);
             INSERT INTO authors VALUES (1, 'Ursula K. Le Guin'), (2, 'Ruth Robbins'), (3, 'Someone');
             INSERT INTO books_authors_link VALUES (1, 1, 1), (2, 1, 2), (3, 2, 3);
             INSERT INTO series VALUES (1, 'Earthsea');
             INSERT INTO books_series_link VALUES (1, 1, 1);
             INSERT INTO tags VALUES (1, 'Fantasy'), (2, 'Classics');
             INSERT INTO books_tags_link VALUES (1, 1, 1), (2, 1, 2);
             INSERT INTO data VALUES (1, 1, 'EPUB', 'A Wizard of Earthsea - Ursula K. Le Guin');
             INSERT INTO data VALUES (2, 2, 'AZW3', 'Notes - Someone');",
        )
        .unwrap();
        let dir = root
            .join("Ursula K. Le Guin")
            .join("A Wizard of Earthsea (1)");
        std::fs::create_dir_all(&dir).unwrap();
        epub(
            &dir.join("A Wizard of Earthsea - Ursula K. Le Guin.epub"),
            "wizard_of_earthsea_v2_final",
        );
        let img = image::RgbImage::from_fn(300, 450, |x, _| image::Rgb([x as u8, 40, 90]));
        img.save(dir.join("cover.jpg")).unwrap();
        for i in 0..extra {
            let id = 3 + i as i64;
            let rel = format!("Author {i}/Book {i} ({id})");
            let name = format!("Book {i} - Author {i}");
            c.execute(
                "INSERT INTO books VALUES (?1, ?2, ?2, ?3, 1.0, 1)",
                params![id, format!("Book {i}"), rel],
            )
            .unwrap();
            c.execute(
                "INSERT INTO data VALUES (?1, ?1, 'EPUB', ?2)",
                params![id, name],
            )
            .unwrap();
            let dir = rel.split('/').fold(root.to_path_buf(), |p, s| p.join(s));
            std::fs::create_dir_all(&dir).unwrap();
            epub(&dir.join(format!("{name}.epub")), &format!("book_{i}"));
            img.save(dir.join("cover.jpg")).unwrap();
        }
    }

    #[test]
    fn calibre_metadata_overlays_the_scan_and_is_read_only() {
        let root = std::env::temp_dir().join(format!("chiba-calibre-{}", now()));
        let covers = root.join("_covers");
        std::fs::create_dir_all(&covers).unwrap();
        make_library(&root, |p, title| {
            crate::library::tests::write_epub(p, title, None)
        });
        let db = root.join(DB_NAME);
        let before = (
            std::fs::read(&db).unwrap(),
            std::fs::metadata(&db).unwrap().modified().unwrap(),
        );

        assert!(is_calibre_library(&root));
        let books = read_library(&root).unwrap();
        assert_eq!(books.len(), 1, "only EPUB formats");
        assert_eq!(books[0].authors, vec!["Ursula K. Le Guin", "Ruth Robbins"]);
        assert_eq!(books[0].tags, vec!["Classics", "Fantasy"]);

        let store = Store::in_memory();
        let folder = store.add_folder(&root.to_string_lossy()).unwrap();
        assert!(index_file(&store, &covers, Some(folder.id), &books[0].path));
        // The file's own OPF title is a working title; Calibre's is the curated one.
        assert_eq!(
            store.library().unwrap()[0].title.as_deref(),
            Some("wizard_of_earthsea_v2_final")
        );
        for _ in 0..2 {
            assert_eq!(
                apply(&store, &covers, &root).unwrap().matched,
                1,
                "idempotent"
            );
        }
        let b = &store.library().unwrap()[0];
        assert_eq!(b.title.as_deref(), Some("A Wizard of Earthsea"));
        assert_eq!(
            b.author.as_deref(),
            Some("Ursula K. Le Guin & Ruth Robbins")
        );
        assert_eq!(b.series.as_deref(), Some("Earthsea"));
        assert_eq!(b.series_index, Some(1.0));
        assert!(b.has_cover, "Calibre's cover.jpg is used");
        assert!(covers.join(format!("{}.jpg", b.key)).is_file());

        let after = (
            std::fs::read(&db).unwrap(),
            std::fs::metadata(&db).unwrap().modified().unwrap(),
        );
        assert!(before == after, "metadata.db must not change");
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn unchanged_books_are_not_rewritten() {
        let root = std::env::temp_dir().join(format!(
            "chiba-calibre-skip-{}-{}",
            std::process::id(),
            now()
        ));
        let covers = root.join("_covers");
        std::fs::create_dir_all(&covers).unwrap();
        make_library(&root, |p, title| {
            crate::library::tests::write_epub(p, title, None)
        });
        let books = read_library(&root).unwrap();
        let cover = books[0].cover.clone().unwrap();
        let store = Store::in_memory();
        assert!(index_file(&store, &covers, None, &books[0].path));
        let first = apply(&store, &covers, &root).unwrap();
        assert_eq!(
            first,
            Applied {
                matched: 1,
                covers: 1
            }
        );
        let key = store.library().unwrap()[0].key.clone();
        let thumb = covers.join(format!("{key}.jpg"));
        let changes = |store: &Store| -> i64 {
            store
                .conn()
                .query_row("SELECT total_changes()", [], |r| r.get(0))
                .unwrap()
        };
        // Indexed long ago; a marker shows whether the thumbnail is cut again.
        store
            .conn()
            .execute("UPDATE books SET indexed_at = 1", [])
            .unwrap();
        std::fs::write(&thumb, b"marker").unwrap();
        let before = changes(&store);
        let again = apply(&store, &covers, &root).unwrap();
        assert_eq!(
            again,
            Applied {
                matched: 1,
                covers: 0
            }
        );
        assert_eq!(changes(&store), before, "no writes when nothing changed");
        assert_eq!(std::fs::read(&thumb).unwrap(), b"marker");

        // Calibre's cover changed after the thumbnail was cut: cut it again.
        let later = std::time::SystemTime::now() + std::time::Duration::from_secs(3600);
        std::fs::File::options()
            .write(true)
            .open(&cover)
            .unwrap()
            .set_modified(later)
            .unwrap();
        assert_eq!(apply(&store, &covers, &root).unwrap().covers, 1);
        assert_ne!(std::fs::read(&thumb).unwrap(), b"marker");

        // A rescan rewrote the thumbnail from the EPUB's own cover: Calibre's goes back on.
        let earlier = std::time::SystemTime::now() - std::time::Duration::from_secs(3600);
        std::fs::File::options()
            .write(true)
            .open(&cover)
            .unwrap()
            .set_modified(earlier)
            .unwrap();
        std::fs::write(&thumb, b"marker").unwrap();
        store
            .conn()
            .execute("UPDATE books SET indexed_at = ?1", [now() + 7_200_000])
            .unwrap();
        assert_eq!(apply(&store, &covers, &root).unwrap().covers, 1);
        assert_ne!(std::fs::read(&thumb).unwrap(), b"marker");
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn every_book_gets_its_cover_when_cut_in_parallel() {
        let root = std::env::temp_dir().join(format!(
            "chiba-calibre-many-{}-{}",
            std::process::id(),
            now()
        ));
        let covers = root.join("_covers");
        std::fs::create_dir_all(&covers).unwrap();
        make_library_with(&root, 11, |p, title| {
            crate::library::tests::write_epub(p, title, None)
        });
        let books = read_library(&root).unwrap();
        assert_eq!(books.len(), 12);
        assert!(books.iter().all(|b| b.cover.is_some()));
        let store = Store::in_memory();
        for b in &books {
            assert!(index_file(&store, &covers, None, &b.path));
        }
        store
            .conn()
            .execute("UPDATE books SET has_cover = 0", [])
            .unwrap();
        assert_eq!(
            apply(&store, &covers, &root).unwrap(),
            Applied {
                matched: 12,
                covers: 12
            }
        );
        let library = store.library().unwrap();
        assert_eq!(library.len(), 12);
        for b in &library {
            assert!(b.has_cover, "{:?} has a cover", b.title);
            assert!(covers.join(format!("{}.jpg", b.key)).is_file());
        }
        assert_eq!(apply(&store, &covers, &root).unwrap().covers, 0);
        std::fs::remove_dir_all(root).ok();
    }
}
