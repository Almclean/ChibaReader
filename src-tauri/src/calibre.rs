//! Calibre libraries (#37). A library folder with Calibre's `metadata.db` at its root is a
//! Calibre library: after each scan, Calibre's curated metadata (title, authors in order,
//! series, tags) and its `cover.jpg` are laid over what the EPUB files themselves say.
//!
//! The database is opened read-only and never written; matching is by file path and books are
//! keyed by content fingerprint, so importing again changes nothing.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use rusqlite::{Connection, OpenFlags, params};

use crate::library::write_thumbnail;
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

impl Store {
    /// Lay Calibre metadata over an indexed book (matched by path). Returns its key if found.
    pub fn apply_calibre(&self, b: &CalibreBook) -> rusqlite::Result<Option<String>> {
        let path = b.path.to_string_lossy();
        let conn = self.conn();
        let key: Option<String> = conn
            .query_row(
                "SELECT key FROM books WHERE path = ?1",
                [path.as_ref()],
                |r| r.get(0),
            )
            .ok();
        if let Some(key) = &key {
            conn.execute(
                "UPDATE books SET title = ?2, author = COALESCE(?3, author), series = ?4,
                   series_index = ?5, tags = ?6 WHERE key = ?1",
                params![
                    key,
                    b.title,
                    (!b.authors.is_empty()).then(|| b.authors.join(" & ")),
                    b.series,
                    b.series_index,
                    (!b.tags.is_empty()).then(|| b.tags.join(", ")),
                ],
            )?;
        }
        Ok(key)
    }
}

/// Apply a Calibre library's metadata to the books a scan indexed. Returns how many matched.
pub fn apply(store: &Store, covers: &Path, root: &Path) -> rusqlite::Result<usize> {
    let mut matched = 0;
    for book in read_library(root)? {
        if let Some(key) = store.apply_calibre(&book)? {
            matched += 1;
            if let Some(cover) = &book.cover
                && let Ok(bytes) = std::fs::read(cover)
                && write_thumbnail(&bytes, &covers.join(format!("{key}.jpg")))
            {
                store
                    .conn()
                    .execute("UPDATE books SET has_cover = 1 WHERE key = ?1", [&key])?;
            }
        }
    }
    Ok(matched)
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use crate::library::index_file;
    use crate::store::now;

    /// A minimal Calibre library: the tables and columns ChibaReader reads.
    pub fn make_library(root: &Path, epub: impl Fn(&Path, &str)) {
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
            assert_eq!(apply(&store, &covers, &root).unwrap(), 1, "idempotent");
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
}
