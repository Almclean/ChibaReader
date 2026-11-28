//! Library (#32, #33, #34): folders the user adds are scanned in the background. Each EPUB's
//! metadata is read from its OPF, its cover is cut into a cached thumbnail, and the result is
//! stored on the same row as its reading progress (keyed by content fingerprint, so moves and
//! renames keep progress). Rescans skip files whose size and modified time are unchanged.

use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{BufReader, Read};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant, UNIX_EPOCH};

use quick_xml::events::{BytesStart, Event};
use quick_xml::{Reader, XmlVersion};
use rusqlite::{OptionalExtension, params};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::store::{Store, fingerprint, now};

/// Event sent while a folder is being scanned.
pub const PROGRESS_EVENT: &str = "library-progress";

/// Thumbnail height in pixels (covers display at up to about half this).
const THUMB_HEIGHT: u32 = 420;

// ---------------------------------------------------------------------------------------------
// EPUB metadata

#[derive(Debug, Default, Clone, PartialEq)]
pub struct EpubMeta {
    pub title: Option<String>,
    pub authors: Vec<String>,
    pub series: Option<String>,
    pub series_index: Option<f64>,
    pub language: Option<String>,
    pub publisher: Option<String>,
    pub description: Option<String>,
    /// Zip path of the cover image, resolved against the OPF.
    pub cover: Option<String>,
}

/// An element whose text is being collected, with the attributes that matter for it.
struct Open {
    name: String,
    id: Option<String>,
    /// EPUB 3 `property` or EPUB 2 `opf:role`.
    prop: Option<String>,
    refines: Option<String>,
}

#[derive(Default)]
struct ManifestItem {
    id: String,
    href: String,
    media_type: String,
    properties: String,
}

/// Element or attribute name without its namespace prefix ("dc:title" -> "title").
fn strip_prefix(name: &str) -> &str {
    name.rsplit_once(':').map_or(name, |(_, local)| local)
}

fn local_name(e: &BytesStart) -> String {
    strip_prefix(e.name().as_ref()).to_ascii_lowercase()
}

fn attr(e: &BytesStart, key: &str) -> Option<String> {
    e.attributes().flatten().find_map(|a| {
        strip_prefix(a.key.as_ref())
            .eq_ignore_ascii_case(key)
            .then(|| {
                a.normalized_value(XmlVersion::Implicit1_0)
                    .map(|v| v.into_owned())
                    .unwrap_or_default()
            })
    })
}

/// Strip markup and collapse whitespace (descriptions are often escaped HTML).
fn plain_text(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut in_tag = false;
    for c in s.chars() {
        match c {
            '<' => in_tag = true,
            '>' if in_tag => {
                in_tag = false;
                out.push(' ');
            }
            _ if !in_tag => out.push(c),
            _ => {}
        }
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn non_empty(s: String) -> Option<String> {
    let t = s.trim();
    (!t.is_empty()).then(|| t.to_owned())
}

/// Resolve an OPF-relative href to a zip path ("OEBPS/content.opf" + "../images/c.jpg").
pub(crate) fn resolve_href(opf_path: &str, href: &str) -> String {
    let href = crate::books::percent_decode(href.split('#').next().unwrap_or(href));
    let mut parts: Vec<&str> = opf_path.split('/').collect();
    parts.pop();
    for seg in href.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            s => parts.push(s),
        }
    }
    parts.join("/")
}

/// Parse an OPF package document.
pub fn parse_opf(xml: &str, opf_path: &str) -> EpubMeta {
    let mut reader = Reader::from_str(xml);
    // No per-event trimming: it would eat the spaces around entities ("book &amp; more").
    // Values are trimmed once, at their end tag.
    let mut meta = EpubMeta::default();
    let mut items: Vec<ManifestItem> = Vec::new();
    let mut cover_id: Option<String> = None;
    // Element whose text we are collecting, with its attributes of interest.
    let mut current: Option<Open> = None;
    let mut text = String::new();
    let mut collections: Vec<(Option<String>, String)> = Vec::new();
    let mut positions: Vec<(String, String)> = Vec::new();
    let mut roles: Vec<(String, String)> = Vec::new();
    let mut creators: Vec<(Option<String>, Option<String>, String)> = Vec::new();

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                let name = local_name(&e);
                match name.as_str() {
                    "title" | "creator" | "language" | "publisher" | "description" | "meta" => {
                        text.clear();
                        if let ("meta", Some(n), Some(c)) =
                            (name.as_str(), attr(&e, "name"), attr(&e, "content"))
                        {
                            meta_name(&mut meta, &mut cover_id, &n, &c);
                        }
                        current = Some(Open {
                            name,
                            id: attr(&e, "id"),
                            prop: attr(&e, "property").or_else(|| attr(&e, "role")),
                            refines: attr(&e, "refines"),
                        });
                    }
                    "item" => items.push(item(&e)),
                    _ => {}
                }
            }
            Ok(Event::Empty(e)) => match local_name(&e).as_str() {
                "item" => items.push(item(&e)),
                "meta" => {
                    if let (Some(n), Some(c)) = (attr(&e, "name"), attr(&e, "content")) {
                        meta_name(&mut meta, &mut cover_id, &n, &c);
                    }
                }
                _ => {}
            },
            Ok(Event::Text(t)) => {
                if current.is_some() {
                    text.push_str(&t.xml10_content());
                }
            }
            Ok(Event::GeneralRef(r)) => {
                if current.is_some() {
                    let name = r.xml10_content();
                    text.push_str(match name.as_ref() {
                        "amp" => "&",
                        "lt" => "<",
                        "gt" => ">",
                        "quot" => "\"",
                        "apos" => "'",
                        _ => "",
                    });
                    if let Some(c) = r.resolve_char_ref().ok().flatten() {
                        text.push(c);
                    }
                }
            }
            Ok(Event::CData(t)) => {
                if current.is_some() {
                    text.push_str(&t.xml10_content());
                }
            }
            Ok(Event::End(e)) => {
                let name = e.local_name().as_ref().to_ascii_lowercase();
                if let Some(open) = current.take() {
                    if open.name != name {
                        current = Some(open);
                        continue;
                    }
                    let Open {
                        name: cur,
                        id,
                        prop,
                        refines,
                    } = open;
                    let value = text.trim().to_owned();
                    match cur.as_str() {
                        "title" if meta.title.is_none() => meta.title = non_empty(value),
                        "creator" => creators.push((id, prop, value)),
                        "language" if meta.language.is_none() => meta.language = non_empty(value),
                        "publisher" if meta.publisher.is_none() => {
                            meta.publisher = non_empty(value)
                        }
                        "description" if meta.description.is_none() => {
                            meta.description = non_empty(plain_text(&value))
                        }
                        "meta" => match (prop.as_deref(), refines) {
                            (Some("belongs-to-collection"), _) => collections.push((id, value)),
                            (Some("group-position"), Some(r)) => positions.push((r, value)),
                            (Some("role"), Some(r)) => roles.push((r, value)),
                            _ => {}
                        },
                        _ => {}
                    }
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }

    // Authors: creators whose role (EPUB 2 attribute or EPUB 3 refinement) is "aut" or unset.
    meta.authors = creators
        .into_iter()
        .filter(|(id, role, _)| {
            let refined = id
                .as_ref()
                .and_then(|id| roles.iter().find(|(r, _)| r.trim_start_matches('#') == id))
                .map(|(_, v)| v.as_str());
            matches!(refined.or(role.as_deref()), None | Some("aut"))
        })
        .filter_map(|(_, _, name)| non_empty(name))
        .collect();

    // EPUB 3 series, unless Calibre's metadata already gave one.
    if meta.series.is_none()
        && let Some((id, name)) = collections.into_iter().next()
    {
        meta.series = non_empty(name);
        meta.series_index = id
            .and_then(|id| {
                positions
                    .iter()
                    .find(|(r, _)| r.trim_start_matches('#') == id)
            })
            .and_then(|(_, p)| p.trim().parse().ok());
    }

    let is_image = |i: &&ManifestItem| i.media_type.starts_with("image/");
    let cover = items
        .iter()
        .find(|i| i.properties.split_whitespace().any(|p| p == "cover-image"))
        .or_else(|| {
            cover_id
                .as_ref()
                .and_then(|id| items.iter().find(|i| &i.id == id))
                .filter(is_image)
        })
        .or_else(|| {
            items.iter().filter(is_image).find(|i| {
                i.id.to_ascii_lowercase().contains("cover")
                    || i.href.to_ascii_lowercase().contains("cover")
            })
        })
        .or_else(|| items.iter().find(is_image));
    meta.cover = cover.map(|i| resolve_href(opf_path, &i.href));
    meta
}

fn item(e: &BytesStart) -> ManifestItem {
    ManifestItem {
        id: attr(e, "id").unwrap_or_default(),
        href: attr(e, "href").unwrap_or_default(),
        media_type: attr(e, "media-type").unwrap_or_default(),
        properties: attr(e, "properties").unwrap_or_default(),
    }
}

fn meta_name(meta: &mut EpubMeta, cover_id: &mut Option<String>, name: &str, content: &str) {
    match name {
        "cover" => *cover_id = Some(content.to_owned()),
        "calibre:series" => meta.series = non_empty(content.to_owned()),
        "calibre:series_index" => meta.series_index = content.trim().parse().ok(),
        _ => {}
    }
}

fn read_entry(zip: &mut zip::ZipArchive<BufReader<File>>, name: &str) -> Option<Vec<u8>> {
    let mut entry = zip.by_name(name).ok()?;
    // Guard against absurd entries (zip bombs, broken sizes).
    if entry.size() > 64 * 1024 * 1024 {
        return None;
    }
    let mut buf = Vec::with_capacity(entry.size() as usize);
    entry.read_to_end(&mut buf).ok()?;
    Some(buf)
}

/// Read an EPUB's metadata and its cover image bytes.
pub fn read_epub(path: &Path) -> Result<(EpubMeta, Option<Vec<u8>>), String> {
    let file = File::open(path).map_err(|e| e.to_string())?;
    let mut zip = zip::ZipArchive::new(BufReader::new(file)).map_err(|e| e.to_string())?;
    let container = read_entry(&mut zip, "META-INF/container.xml").ok_or("no container.xml")?;
    let container = String::from_utf8_lossy(&container);
    let opf_path = container
        .split("full-path=\"")
        .nth(1)
        .and_then(|s| s.split('"').next())
        .or_else(|| {
            container
                .split("full-path='")
                .nth(1)
                .and_then(|s| s.split('\'').next())
        })
        .ok_or("no rootfile")?
        .to_owned();
    let opf = read_entry(&mut zip, &opf_path).ok_or("missing OPF")?;
    let meta = parse_opf(&String::from_utf8_lossy(&opf), &opf_path);
    let cover = meta.cover.as_ref().and_then(|c| read_entry(&mut zip, c));
    Ok((meta, cover))
}

/// Decode an image with limits: a huge (or hostile) cover would otherwise allocate gigabytes, on
/// several scan workers at once. Too-large images simply get no thumbnail.
pub(crate) fn decode_limited(bytes: &[u8]) -> Option<image::DynamicImage> {
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(16_384);
    limits.max_image_height = Some(16_384);
    limits.max_alloc = Some(256 * 1024 * 1024);
    let mut reader = image::ImageReader::new(std::io::Cursor::new(bytes))
        .with_guessed_format()
        .ok()?;
    reader.limits(limits);
    reader.decode().ok()
}

/// Decode a cover and write a JPEG thumbnail. Returns whether one was written.
pub fn write_thumbnail(bytes: &[u8], out: &Path) -> bool {
    let Some(img) = decode_limited(bytes) else {
        return false;
    };
    let h = THUMB_HEIGHT.min(img.height());
    let w = ((img.width() as f64) * (h as f64) / (img.height().max(1) as f64)).round() as u32;
    let thumb = img.resize(
        w.clamp(1, 600),
        h.max(1),
        image::imageops::FilterType::Triangle,
    );
    let Ok(file) = File::create(out) else {
        return false;
    };
    let mut writer = std::io::BufWriter::new(file);
    let encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut writer, 84);
    thumb.to_rgb8().write_with_encoder(encoder).is_ok()
}

// ---------------------------------------------------------------------------------------------
// Store

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Folder {
    pub id: i64,
    pub path: String,
    /// A Calibre library (metadata.db at its root, #37).
    pub calibre: bool,
}

#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LibraryBook {
    pub key: String,
    pub path: String,
    pub title: Option<String>,
    pub author: Option<String>,
    pub series: Option<String>,
    pub series_index: Option<f64>,
    pub language: Option<String>,
    /// Comma-separated (from Calibre, #37).
    pub tags: Option<String>,
    pub has_cover: bool,
    pub fraction: f64,
    pub opened_at: i64,
    pub added_at: i64,
    pub size: Option<i64>,
    pub exists: bool,
    /// The user edited this book's details (#39).
    pub edited: bool,
}

/// What a scan found for one file.
pub struct Indexed {
    pub key: String,
    pub path: String,
    pub meta: EpubMeta,
    pub has_cover: bool,
    pub size: i64,
    pub mtime: i64,
    /// None for a book opened from outside any library folder.
    pub folder_id: Option<i64>,
}

impl Store {
    pub fn add_folder(&self, path: &str) -> rusqlite::Result<Folder> {
        let conn = self.conn();
        conn.execute(
            "INSERT INTO folders (path, added_at) VALUES (?1, ?2) ON CONFLICT(path) DO NOTHING",
            params![path, now()],
        )?;
        let id = conn.query_row("SELECT id FROM folders WHERE path = ?1", [path], |r| {
            r.get(0)
        })?;
        Ok(Folder {
            id,
            path: path.to_owned(),
            calibre: crate::calibre::is_calibre_library(Path::new(path)),
        })
    }

    pub fn folders(&self) -> rusqlite::Result<Vec<Folder>> {
        let mut folders: Vec<Folder> = {
            let conn = self.conn();
            let mut stmt = conn.prepare("SELECT id, path FROM folders ORDER BY path")?;
            stmt.query_map([], |r| {
                Ok(Folder {
                    id: r.get(0)?,
                    path: r.get(1)?,
                    calibre: false,
                })
            })?
            .collect::<Result<_, _>>()?
        };
        // The filesystem is checked outside the store lock (a folder may be on a slow drive).
        for f in &mut folders {
            f.calibre = crate::calibre::is_calibre_library(Path::new(&f.path));
        }
        Ok(folders)
    }

    /// Forget a folder. Its books that were never opened go too; books with reading progress
    /// stay (they are still in Recent, and come back if the folder is added again).
    pub fn remove_folder(&self, id: i64) -> rusqlite::Result<()> {
        let conn = self.conn();
        conn.execute(
            "DELETE FROM books WHERE folder_id = ?1 AND opened_at = 0 AND cfi IS NULL",
            [id],
        )?;
        conn.execute(
            "UPDATE books SET folder_id = NULL WHERE folder_id = ?1",
            [id],
        )?;
        conn.execute("DELETE FROM folders WHERE id = ?1", [id])?;
        Ok(())
    }

    /// Size and modified time last indexed for a path, to skip unchanged files on rescan.
    pub fn indexed_stat(&self, path: &str) -> rusqlite::Result<Option<(i64, i64)>> {
        // Cached statements: these two run once per file on every scan.
        self.conn()
            .prepare_cached(
                "SELECT size, mtime FROM books WHERE path = ?1 AND indexed_at IS NOT NULL",
            )?
            .query_row([path], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()
    }

    /// Insert or refresh an indexed book, keeping its progress, settings and open time.
    pub fn upsert_indexed(&self, b: &Indexed) -> rusqlite::Result<()> {
        let m = &b.meta;
        // " & " because Kindle conversions give names surname-first ("Le Guin, Ursula K.").
        let author = (!m.authors.is_empty()).then(|| m.authors.join(" & "));
        self.conn().prepare_cached(
            "INSERT INTO books (key, path, title, author, series, series_index, language, publisher,
                description, has_cover, size, mtime, folder_id, indexed_at, added_at, opened_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?14, 0)
             ON CONFLICT(key) DO UPDATE SET path = excluded.path,
               title = COALESCE(excluded.title, books.title),
               author = COALESCE(excluded.author, books.author),
               series = excluded.series, series_index = excluded.series_index,
               language = excluded.language, publisher = excluded.publisher,
               description = excluded.description, has_cover = excluded.has_cover,
               size = excluded.size, mtime = excluded.mtime,
               folder_id = COALESCE(excluded.folder_id, books.folder_id),
               indexed_at = excluded.indexed_at",
        )?
        .execute(params![
                b.key,
                b.path,
                m.title,
                author,
                m.series,
                m.series_index,
                m.language,
                m.publisher,
                m.description,
                b.has_cover,
                b.size,
                b.mtime,
                b.folder_id,
                now()
            ],
        )?;
        Ok(())
    }

    /// Drop books of a folder whose files were not found by a scan. Books with reading
    /// progress are kept (shown as missing) so a moved file can pick its progress back up.
    pub fn prune_folder(&self, folder_id: i64, seen: &HashSet<String>) -> rusqlite::Result<usize> {
        let rows: Vec<(String, String, i64, Option<String>)> = {
            let conn = self.conn();
            let mut stmt =
                conn.prepare("SELECT key, path, opened_at, cfi FROM books WHERE folder_id = ?1")?;
            stmt.query_map([folder_id], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
            })?
            .collect::<Result<_, _>>()?
        };
        // Stat outside the lock, then write every change in one transaction.
        let gone: Vec<(String, bool)> = rows
            .into_iter()
            .filter(|(_, path, _, _)| !seen.contains(path) && !Path::new(path).is_file())
            .map(|(key, _, opened_at, cfi)| (key, opened_at == 0 && cfi.is_none()))
            .collect();
        if gone.is_empty() {
            return Ok(0);
        }
        let conn = self.conn();
        let tx = conn.unchecked_transaction()?;
        let mut removed = 0;
        for (key, unread) in gone {
            if unread {
                tx.execute("DELETE FROM books WHERE key = ?1", [&key])?;
                removed += 1;
            } else {
                tx.execute("UPDATE books SET folder_id = NULL WHERE key = ?1", [&key])?;
            }
        }
        tx.commit()?;
        Ok(removed)
    }

    /// Every book the library knows: indexed from folders or opened from anywhere, unless the
    /// reader removed it (#136).
    pub fn library(&self) -> rusqlite::Result<Vec<LibraryBook>> {
        let mut books = self.library_rows()?;
        // Files are checked after the lock is released: thousands of stats (on a network or
        // sleeping drive, perhaps) must not hold up every other store call.
        for b in &mut books {
            b.exists = Path::new(&b.path).is_file();
        }
        Ok(books)
    }

    fn library_rows(&self) -> rusqlite::Result<Vec<LibraryBook>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(
            "SELECT key, path, title, author, series, series_index, language, has_cover, fraction,
                opened_at, added_at, size, tags, overrides FROM books WHERE removed_at IS NULL",
        )?;
        stmt.query_map([], |r| {
            let mut book = LibraryBook {
                key: r.get(0)?,
                exists: false,
                path: r.get(1)?,
                title: r.get(2)?,
                author: r.get(3)?,
                series: r.get(4)?,
                series_index: r.get(5)?,
                language: r.get(6)?,
                has_cover: r.get::<_, i64>(7)? != 0,
                fraction: r.get(8)?,
                opened_at: r.get(9)?,
                added_at: r.get(10)?,
                size: r.get(11)?,
                tags: r.get(12)?,
                edited: false,
            };
            // The user's edits (#39) win over indexed metadata.
            crate::edits::Overrides::parse(r.get::<_, Option<String>>(13)?.as_deref())
                .apply(&mut book);
            Ok(book)
        })?
        .collect()
    }
}

// ---------------------------------------------------------------------------------------------
// Scanning

/// Folders being scanned right now, and whether another scan was requested meanwhile (a file
/// changed mid-scan): that folder is scanned once more when the current scan ends.
#[derive(Default)]
pub struct Scans(pub Mutex<HashMap<i64, bool>>);

/// Thumbnails live in `<app data>/covers/<key>.jpg`.
pub struct CoverDir(pub PathBuf);

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ScanProgress {
    pub folder_id: i64,
    pub done: usize,
    pub total: usize,
    pub added: usize,
    pub finished: bool,
}

fn epubs_in(root: &Path) -> Vec<PathBuf> {
    walkdir::WalkDir::new(root)
        .follow_links(false)
        .into_iter()
        .filter_map(Result::ok)
        .filter(|e| e.file_type().is_file() && crate::pdf::is_book_ext(e.path()))
        .map(|e| e.into_path())
        .collect()
}

fn stat(path: &Path) -> Option<(i64, i64)> {
    let md = std::fs::metadata(path).ok()?;
    let mtime = md
        .modified()
        .ok()?
        .duration_since(UNIX_EPOCH)
        .ok()?
        .as_millis() as i64;
    Some((md.len() as i64, mtime))
}

/// Index one file unless it is unchanged since the last scan. Returns whether it was (re)indexed.
pub fn index_file(store: &Store, covers: &Path, folder_id: Option<i64>, path: &Path) -> bool {
    let path_str = path.to_string_lossy().into_owned();
    let Some((size, mtime)) = stat(path) else {
        return false;
    };
    if store.indexed_stat(&path_str).ok().flatten() == Some((size, mtime)) {
        return false;
    }
    let Ok(key) = fingerprint(path) else {
        return false;
    };
    let cover_jpg = covers.join(format!("{key}.jpg"));
    let (meta, has_cover) = if crate::pdf::looks_like_pdf(path).unwrap_or(false) {
        let Ok(meta) = crate::pdf::read_pdf_meta(path) else {
            return false;
        };
        let has_cover = crate::pdf::write_pdf_cover(path, &cover_jpg);
        (meta, has_cover)
    } else {
        // Not a readable EPUB (damaged or mislabelled): it would never open, so it stays out.
        let Ok((meta, cover)) = read_epub(path) else {
            return false;
        };
        let has_cover = cover
            .as_deref()
            .is_some_and(|bytes| write_thumbnail(bytes, &cover_jpg));
        (meta, has_cover)
    };
    store
        .upsert_indexed(&Indexed {
            key,
            path: path_str,
            meta,
            has_cover,
            size,
            mtime,
            folder_id,
        })
        .is_ok()
}

/// Worker threads per folder scan, and the most files indexed at once across all of them.
pub(crate) fn scan_workers() -> usize {
    std::thread::available_parallelism()
        .map_or(2, |n| n.get())
        .clamp(1, 6)
}

/// Files being indexed right now, across every folder scan. Startup scans every folder at once;
/// without a shared limit each ran its own pool, multiplying threads and decoded covers in memory.
struct ScanSlots {
    busy: Mutex<usize>,
    freed: Condvar,
}

static SCAN_SLOTS: ScanSlots = ScanSlots {
    busy: Mutex::new(0),
    freed: Condvar::new(),
};

pub(crate) struct ScanSlot;

impl ScanSlot {
    pub(crate) fn acquire() -> Self {
        let max = scan_workers();
        let mut busy = SCAN_SLOTS.busy.lock().unwrap();
        while *busy >= max {
            busy = SCAN_SLOTS.freed.wait(busy).unwrap();
        }
        *busy += 1;
        ScanSlot
    }
}

impl Drop for ScanSlot {
    fn drop(&mut self) {
        *SCAN_SLOTS.busy.lock().unwrap() -= 1;
        SCAN_SLOTS.freed.notify_one();
    }
}

/// Scan a folder on worker threads, reporting progress to the window.
pub fn scan_folder<R: tauri::Runtime>(app: &AppHandle<R>, folder: Folder) {
    {
        let state = app.state::<Scans>();
        let mut scans = state.0.lock().unwrap();
        if let Some(pending) = scans.get_mut(&folder.id) {
            *pending = true;
            return;
        }
        scans.insert(folder.id, false);
    }
    let files = epubs_in(Path::new(&folder.path));
    let total = files.len();
    let done = AtomicUsize::new(0);
    let added = AtomicUsize::new(0);
    let next = AtomicUsize::new(0);
    let last_emit = Mutex::new(Instant::now() - Duration::from_secs(1));
    let store = app.state::<Store>();
    let covers = app.state::<CoverDir>().0.clone();
    let emit = |finished: bool| {
        let _ = app.emit(
            PROGRESS_EVENT,
            ScanProgress {
                folder_id: folder.id,
                done: done.load(Ordering::Relaxed),
                total,
                added: added.load(Ordering::Relaxed),
                finished,
            },
        );
    };
    emit(false);
    let workers = scan_workers().min(total.max(1));
    std::thread::scope(|s| {
        for _ in 0..workers {
            s.spawn(|| {
                loop {
                    let i = next.fetch_add(1, Ordering::Relaxed);
                    let Some(path) = files.get(i) else { break };
                    let slot = ScanSlot::acquire();
                    let indexed = index_file(&store, &covers, Some(folder.id), path);
                    drop(slot);
                    if indexed {
                        added.fetch_add(1, Ordering::Relaxed);
                    }
                    done.fetch_add(1, Ordering::Relaxed);
                    let mut last = last_emit.lock().unwrap();
                    if last.elapsed() > Duration::from_millis(200) {
                        *last = Instant::now();
                        drop(last);
                        emit(false);
                    }
                }
            });
        }
    });
    let seen: HashSet<String> = files
        .iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect();
    let _ = store.prune_folder(folder.id, &seen);
    let root = Path::new(&folder.path);
    let mut covers_changed = added.load(Ordering::Relaxed) > 0;
    if crate::calibre::is_calibre_library(root)
        && let Ok(applied) = crate::calibre::apply(&store, &covers, root)
    {
        covers_changed |= applied.covers > 0;
    }
    // Rewritten thumbnails may have a different colour.
    if covers_changed {
        app.state::<crate::tint::TintCache>().clear();
    }
    let again = app
        .state::<Scans>()
        .0
        .lock()
        .unwrap()
        .remove(&folder.id)
        .unwrap_or(false);
    emit(true);
    // New or changed books get their text indexed for full-text search (#38).
    crate::search::kick(app);
    if again {
        scan_folder(app, folder);
    }
}

/// Index a book that was opened directly (not from a library folder), so it gets its cover and
/// metadata on the shelves too. Off the UI thread; unchanged files are skipped.
pub fn index_opened<R: tauri::Runtime>(app: &AppHandle<R>, path: String) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let covers = app.state::<CoverDir>().0.clone();
        if index_file(&app.state::<Store>(), &covers, None, Path::new(&path)) {
            app.state::<crate::tint::TintCache>().clear();
        }
    });
}

pub(crate) fn spawn_scan<R: tauri::Runtime>(app: &AppHandle<R>, folder: Folder) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || scan_folder(&app, folder));
}

/// Rescan every library folder (at startup: picks up files added or removed while closed).
pub fn rescan_all<R: tauri::Runtime>(app: &AppHandle<R>) {
    if let Ok(folders) = app.state::<Store>().folders() {
        for f in folders {
            spawn_scan(app, f);
        }
    }
}

/// At startup: rescan every folder and start watching it for changes (#33).
pub fn start<R: tauri::Runtime>(app: &AppHandle<R>) {
    if let Ok(folders) = app.state::<Store>().folders() {
        for f in folders {
            #[cfg(desktop)]
            crate::watch::watch(app, &f);
            spawn_scan(app, f);
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Commands

fn db_err(e: rusqlite::Error) -> String {
    e.to_string()
}

#[tauri::command]
pub fn library_add_folder<R: tauri::Runtime>(
    app: AppHandle<R>,
    path: String,
) -> Result<Folder, String> {
    let dir = PathBuf::from(&path);
    if !dir.is_dir() {
        return Err(format!("Not a folder: {path}"));
    }
    let canonical = dunce_like(&dir);
    let folder = app
        .state::<Store>()
        .add_folder(&canonical)
        .map_err(db_err)?;
    #[cfg(desktop)]
    crate::watch::watch(&app, &folder);
    spawn_scan(&app, folder.clone());
    Ok(folder)
}

/// Canonicalize without Windows' `\\?\` verbatim prefix, so paths stay readable and comparable.
fn dunce_like(p: &Path) -> String {
    let c = std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    let s = c.to_string_lossy().into_owned();
    s.strip_prefix(r"\\?\").map(str::to_owned).unwrap_or(s)
}

// Commands that touch the store or the filesystem run off the main thread (`async`): a plain
// command runs on the UI thread, so a slow drive or a busy store lock would freeze the window.

#[tauri::command(async)]
pub fn library_folders(store: State<'_, Store>) -> Result<Vec<Folder>, String> {
    store.folders().map_err(db_err)
}

#[tauri::command]
#[cfg_attr(mobile, allow(unused_variables))]
pub fn library_remove_folder<R: tauri::Runtime>(
    app: AppHandle<R>,
    id: i64,
    store: State<'_, Store>,
) -> Result<(), String> {
    #[cfg(desktop)]
    crate::watch::unwatch(&app, id);
    store.remove_folder(id).map_err(db_err)
}

#[tauri::command]
pub fn library_rescan<R: tauri::Runtime>(app: AppHandle<R>) {
    rescan_all(&app);
}

/// Every book, with a stat per file: on the blocking pool.
#[tauri::command]
pub async fn library_books<R: tauri::Runtime>(
    app: AppHandle<R>,
) -> Result<Vec<LibraryBook>, String> {
    tauri::async_runtime::spawn_blocking(move || app.state::<Store>().library().map_err(db_err))
        .await
        .map_err(|e| e.to_string())?
}

/// The cached thumbnail file for a key, for the `book://localhost/cover/<key>` route.
pub fn cover_file(dir: &Path, key: &str) -> Option<PathBuf> {
    if key.is_empty() || key.len() > 128 || !key.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    Some(crate::edits::cover_path(dir, key))
}

/// Bytes of a cached thumbnail.
#[cfg(test)]
pub fn cover_bytes(dir: &Path, key: &str) -> Option<Vec<u8>> {
    std::fs::read(cover_file(dir, key)?).ok()
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::io::Write;
    use zip::write::SimpleFileOptions;

    const OPF3: &str = r##"<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>The Quiet Archive</dc:title>
    <dc:creator id="c1">Ada Writer</dc:creator>
    <meta refines="#c1" property="role" scheme="marc:relators">aut</meta>
    <dc:creator id="c2">Ed Itor</dc:creator>
    <meta refines="#c2" property="role" scheme="marc:relators">edt</meta>
    <dc:language>en-GB</dc:language>
    <dc:description>&lt;p&gt;A &lt;b&gt;calm&lt;/b&gt; book &amp; more.&lt;/p&gt;</dc:description>
    <meta property="belongs-to-collection" id="s1">Stacks</meta>
    <meta refines="#s1" property="group-position">2</meta>
  </metadata>
  <manifest>
    <item id="logo" href="images/logo.png" media-type="image/png"/>
    <item id="cov" href="images/front%20cover.jpg" media-type="image/jpeg" properties="cover-image"/>
  </manifest>
</package>"##;

    const OPF2: &str = r##"<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf" xmlns:opf="http://www.idpf.org/2007/opf" version="2.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>Old Map Room</dc:title>
    <dc:creator opf:role="aut">Bo Author</dc:creator>
    <dc:creator opf:role="ill">Il Lustrator</dc:creator>
    <meta name="calibre:series" content="Maps"/>
    <meta name="calibre:series_index" content="3.0"/>
    <meta name="cover" content="cover-img"/>
  </metadata>
  <manifest>
    <item id="cover-img" href="../Images/cover.jpeg" media-type="image/jpeg"/>
  </manifest>
</package>"##;

    #[test]
    fn parses_epub3_metadata() {
        let m = parse_opf(OPF3, "OEBPS/content.opf");
        assert_eq!(m.title.as_deref(), Some("The Quiet Archive"));
        assert_eq!(m.authors, vec!["Ada Writer"]);
        assert_eq!(m.language.as_deref(), Some("en-GB"));
        assert_eq!(m.description.as_deref(), Some("A calm book & more."));
        assert_eq!(m.series.as_deref(), Some("Stacks"));
        assert_eq!(m.series_index, Some(2.0));
        assert_eq!(m.cover.as_deref(), Some("OEBPS/images/front cover.jpg"));
    }

    #[test]
    fn parses_epub2_calibre_metadata() {
        let m = parse_opf(OPF2, "OPS/Text/content.opf");
        assert_eq!(m.authors, vec!["Bo Author"]);
        assert_eq!(m.series.as_deref(), Some("Maps"));
        assert_eq!(m.series_index, Some(3.0));
        assert_eq!(m.cover.as_deref(), Some("OPS/Images/cover.jpeg"));
    }

    fn png(w: u32, h: u32) -> Vec<u8> {
        let img = image::RgbImage::from_fn(w, h, |x, y| image::Rgb([x as u8, y as u8, 120]));
        let mut out = std::io::Cursor::new(Vec::new());
        img.write_to(&mut out, image::ImageFormat::Png).unwrap();
        out.into_inner()
    }

    fn temp_dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("chiba-{name}-{}", now()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    pub(crate) fn write_epub(path: &Path, title: &str, cover: Option<&[u8]>) {
        let mut zip = zip::ZipWriter::new(File::create(path).unwrap());
        let o = SimpleFileOptions::default();
        zip.start_file("mimetype", o).unwrap();
        zip.write_all(b"application/epub+zip").unwrap();
        zip.start_file("META-INF/container.xml", o).unwrap();
        zip.write_all(br#"<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>"#).unwrap();
        zip.start_file("OEBPS/content.opf", o).unwrap();
        let manifest = if cover.is_some() {
            r#"<item id="c" href="c.png" media-type="image/png" properties="cover-image"/>"#
        } else {
            ""
        };
        write!(zip, r#"<package version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>{title}</dc:title><dc:creator>Someone</dc:creator></metadata><manifest>{manifest}</manifest></package>"#).unwrap();
        if let Some(bytes) = cover {
            zip.start_file("OEBPS/c.png", o).unwrap();
            zip.write_all(bytes).unwrap();
        }
        zip.finish().unwrap();
    }

    #[test]
    fn indexes_files_makes_thumbnails_and_skips_unchanged() {
        let dir = temp_dir("lib");
        let covers = temp_dir("covers");
        let store = Store::in_memory();
        let folder = store.add_folder(&dir.to_string_lossy()).unwrap();
        let a = dir.join("a.epub");
        write_epub(&a, "Alpha", Some(&png(600, 900)));
        write_epub(&dir.join("b.epub"), "Beta", None);

        assert!(index_file(&store, &covers, Some(folder.id), &a));
        assert!(index_file(
            &store,
            &covers,
            Some(folder.id),
            &dir.join("b.epub")
        ));
        assert!(
            !index_file(&store, &covers, Some(folder.id), &a),
            "unchanged file is skipped"
        );

        let books = store.library().unwrap();
        assert_eq!(books.len(), 2);
        let alpha = books
            .iter()
            .find(|b| b.title.as_deref() == Some("Alpha"))
            .unwrap();
        assert!(alpha.has_cover);
        assert_eq!(alpha.opened_at, 0, "indexed books are not 'recent'");
        let thumb = image::open(covers.join(format!("{}.jpg", alpha.key))).unwrap();
        assert_eq!(thumb.height(), THUMB_HEIGHT);
        assert!(store.recent(10).unwrap().is_empty());

        // A move keeps progress: same content, new path.
        store
            .record_open(&alpha.key, &alpha.path, "Alpha", "Someone")
            .unwrap();
        store
            .save_progress(&alpha.key, "epubcfi(/6/2!/4)", 0.3)
            .unwrap();
        let moved = dir.join("sub").join("alpha-renamed.epub");
        std::fs::create_dir_all(moved.parent().unwrap()).unwrap();
        std::fs::rename(&a, &moved).unwrap();
        assert!(index_file(&store, &covers, Some(folder.id), &moved));
        let seen: HashSet<String> = [
            moved.to_string_lossy().into_owned(),
            dir.join("b.epub").to_string_lossy().into_owned(),
        ]
        .into();
        store.prune_folder(folder.id, &seen).unwrap();
        let books = store.library().unwrap();
        let alpha = books
            .iter()
            .find(|b| b.title.as_deref() == Some("Alpha"))
            .unwrap();
        assert_eq!(alpha.path, moved.to_string_lossy());
        assert!((alpha.fraction - 0.3).abs() < 1e-9);

        // A deleted, never-opened book leaves the library.
        std::fs::remove_file(dir.join("b.epub")).unwrap();
        store
            .prune_folder(folder.id, &[moved.to_string_lossy().into_owned()].into())
            .unwrap();
        assert_eq!(store.library().unwrap().len(), 1);

        std::fs::remove_dir_all(dir).ok();
        std::fs::remove_dir_all(covers).ok();
    }

    #[test]
    fn removing_a_folder_keeps_books_with_progress() {
        let store = Store::in_memory();
        let f = store.add_folder("C:/books").unwrap();
        let meta = EpubMeta {
            title: Some("T".into()),
            ..Default::default()
        };
        for (key, path) in [("k1", "C:/books/1.epub"), ("k2", "C:/books/2.epub")] {
            store
                .upsert_indexed(&Indexed {
                    key: key.into(),
                    path: path.into(),
                    meta: meta.clone(),
                    has_cover: false,
                    size: 1,
                    mtime: 1,
                    folder_id: Some(f.id),
                })
                .unwrap();
        }
        store.record_open("k1", "C:/books/1.epub", "T", "").unwrap();
        store.remove_folder(f.id).unwrap();
        let keys: Vec<String> = store
            .library()
            .unwrap()
            .into_iter()
            .map(|b| b.key)
            .collect();
        assert_eq!(keys, vec!["k1"]);
        assert!(store.folders().unwrap().is_empty());
    }

    /// Local only: index the private corpus into a throwaway store and report counts and
    /// timings (never titles).
    ///   CHIBA_CORPUS=... cargo test --release --manifest-path src-tauri/Cargo.toml index_corpus -- --ignored --nocapture
    #[test]
    #[ignore]
    fn index_corpus() {
        let Ok(root) = std::env::var("CHIBA_CORPUS") else {
            return;
        };
        let covers = temp_dir("corpus-covers");
        let store = Store::in_memory();
        let folder = store.add_folder(&root).unwrap();
        let files = epubs_in(Path::new(&root));
        let start = Instant::now();
        let next = AtomicUsize::new(0);
        std::thread::scope(|s| {
            for _ in 0..6 {
                s.spawn(|| {
                    while let Some(p) = files.get(next.fetch_add(1, Ordering::Relaxed)) {
                        index_file(&store, &covers, Some(folder.id), p);
                    }
                });
            }
        });
        let first = start.elapsed();
        let rescan = Instant::now();
        let reindexed = files
            .iter()
            .filter(|p| index_file(&store, &covers, Some(folder.id), p))
            .count();
        let books = store.library().unwrap();
        let count = |f: &dyn Fn(&LibraryBook) -> bool| books.iter().filter(|b| f(b)).count();
        println!(
            "files {} | indexed {} in {:.1?} | rescan {:.1?} ({} reindexed) | with cover {} | with title {} | with author {} | in a series {}",
            files.len(),
            books.len(),
            first,
            rescan.elapsed(),
            reindexed,
            count(&|b| b.has_cover),
            count(&|b| b.title.is_some()),
            count(&|b| b.author.is_some()),
            count(&|b| b.series.is_some()),
        );
        std::fs::remove_dir_all(covers).ok();
    }

    #[test]
    fn oversized_covers_get_no_thumbnail() {
        let dir = temp_dir("huge");
        let out = dir.join("t.jpg");
        assert!(!write_thumbnail(&png(17_000, 1), &out), "too wide");
        assert!(!out.exists());
        assert!(!write_thumbnail(b"not an image", &out));
        assert!(write_thumbnail(&png(300, 450), &out));
        std::fs::remove_dir_all(dir).ok();
    }

    /// Local only: time a scan against an on-disk store, as the app runs it (the in-memory
    /// `index_corpus` hides the cost of commits). Uses CHIBA_CORPUS when set, else a generated
    /// Calibre library of CHIBA_BENCH_BOOKS books (default 700). Prints timings, never titles.
    ///   cargo test --release --manifest-path src-tauri/Cargo.toml bench_scan -- --ignored --nocapture
    #[test]
    #[ignore]
    fn bench_scan() {
        let work = temp_dir("bench");
        let covers = work.join("covers");
        std::fs::create_dir_all(&covers).unwrap();
        let root = match std::env::var("CHIBA_CORPUS") {
            Ok(root) => PathBuf::from(root),
            Err(_) => {
                let n = std::env::var("CHIBA_BENCH_BOOKS")
                    .ok()
                    .and_then(|n| n.parse().ok())
                    .unwrap_or(700);
                let root = work.join("library");
                std::fs::create_dir_all(&root).unwrap();
                // A cover the size of a typical Kindle conversion's.
                let img = image::RgbImage::from_fn(1200, 1800, |x, y| {
                    image::Rgb([(x / 5) as u8, (y / 8) as u8, ((x ^ y) & 255) as u8])
                });
                let mut jpg = std::io::Cursor::new(Vec::new());
                img.write_to(&mut jpg, image::ImageFormat::Jpeg).unwrap();
                let jpg = jpg.into_inner();
                let db = rusqlite::Connection::open(root.join(crate::calibre::DB_NAME)).unwrap();
                db.execute_batch(
                    "CREATE TABLE books (id INTEGER PRIMARY KEY, title TEXT, sort TEXT, path TEXT,
                       series_index REAL, has_cover BOOL);
                     CREATE TABLE authors (id INTEGER PRIMARY KEY, name TEXT);
                     CREATE TABLE books_authors_link (id INTEGER PRIMARY KEY, book INTEGER, author INTEGER);
                     CREATE TABLE series (id INTEGER PRIMARY KEY, name TEXT);
                     CREATE TABLE books_series_link (id INTEGER PRIMARY KEY, book INTEGER, series INTEGER);
                     CREATE TABLE tags (id INTEGER PRIMARY KEY, name TEXT);
                     CREATE TABLE books_tags_link (id INTEGER PRIMARY KEY, book INTEGER, tag INTEGER);
                     CREATE TABLE data (id INTEGER PRIMARY KEY, book INTEGER, format TEXT, name TEXT);
                     INSERT INTO authors VALUES (1, 'Bench Author');
                     INSERT INTO tags VALUES (1, 'Bench');
                     BEGIN;",
                )
                .unwrap();
                for i in 1..=n {
                    let dir = root.join("Bench Author").join(format!("Book {i} ({i})"));
                    std::fs::create_dir_all(&dir).unwrap();
                    write_epub(
                        &dir.join(format!("Book {i}.epub")),
                        &format!("Book {i}"),
                        Some(&jpg),
                    );
                    std::fs::write(dir.join("cover.jpg"), &jpg).unwrap();
                    db.execute(
                        "INSERT INTO books VALUES (?1, ?2, ?2, ?3, 1.0, 1)",
                        params![
                            i,
                            format!("Calibre Book {i}"),
                            format!("Bench Author/Book {i} ({i})")
                        ],
                    )
                    .unwrap();
                    db.execute("INSERT INTO books_authors_link VALUES (?1, ?1, 1)", [i])
                        .unwrap();
                    db.execute("INSERT INTO books_tags_link VALUES (?1, ?1, 1)", [i])
                        .unwrap();
                    db.execute(
                        "INSERT INTO data VALUES (?1, ?1, 'EPUB', ?2)",
                        params![i, format!("Book {i}")],
                    )
                    .unwrap();
                }
                db.execute_batch("COMMIT;").unwrap();
                root
            }
        };
        let store = Store::open(&work.join("library.db")).unwrap();
        let folder = store.add_folder(&root.to_string_lossy()).unwrap();
        let files = epubs_in(&root);
        let pass = || {
            let start = Instant::now();
            let next = AtomicUsize::new(0);
            std::thread::scope(|s| {
                for _ in 0..6 {
                    s.spawn(|| {
                        while let Some(p) = files.get(next.fetch_add(1, Ordering::Relaxed)) {
                            index_file(&store, &covers, Some(folder.id), p);
                        }
                    });
                }
            });
            start.elapsed()
        };
        let first = pass();
        let rescan = pass();
        let seen: HashSet<String> = files
            .iter()
            .map(|p| p.to_string_lossy().into_owned())
            .collect();
        let t = Instant::now();
        store.prune_folder(folder.id, &seen).unwrap();
        let prune = t.elapsed();
        let calibre = || {
            let t = Instant::now();
            let ok = crate::calibre::apply(&store, &covers, &root).is_ok();
            (t.elapsed(), ok)
        };
        let (calibre_first, ok) = calibre();
        let (calibre_again, _) = calibre();
        let t = Instant::now();
        let books = store.library().unwrap().len();
        let list = t.elapsed();
        println!(
            "BENCH files {} | books {books} | first index {first:.2?} | unchanged rescan {rescan:.2?} | prune {prune:.2?} | calibre first {calibre_first:.2?} | calibre unchanged {calibre_again:.2?} (ok {ok}) | library list {list:.2?}",
            files.len()
        );
        drop(store);
        std::fs::remove_dir_all(work).ok();
    }

    #[test]
    fn cover_keys_must_be_hex() {
        let dir = temp_dir("cov");
        std::fs::write(dir.join("abc123.jpg"), b"jpg").unwrap();
        assert_eq!(cover_bytes(&dir, "abc123").as_deref(), Some(&b"jpg"[..]));
        assert_eq!(cover_bytes(&dir, "../secret"), None);
        assert_eq!(cover_bytes(&dir, ""), None);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn migrates_a_v1_database() {
        let dir = temp_dir("mig");
        let db = dir.join("library.db");
        {
            let c = rusqlite::Connection::open(&db).unwrap();
            c.execute_batch(
                "CREATE TABLE books (key TEXT PRIMARY KEY, path TEXT NOT NULL, title TEXT, author TEXT,
                   cfi TEXT, fraction REAL NOT NULL DEFAULT 0, settings TEXT, added_at INTEGER NOT NULL,
                   opened_at INTEGER NOT NULL);
                 CREATE TABLE prefs (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                 INSERT INTO books VALUES ('k', 'x.epub', 'Old', 'A', 'epubcfi(/6/2)', 0.5, NULL, 1, 2);
                 PRAGMA user_version = 1;",
            )
            .unwrap();
        }
        let store = Store::open(&db).unwrap();
        let saved = store.saved("k").unwrap().unwrap();
        assert_eq!(saved.cfi.as_deref(), Some("epubcfi(/6/2)"));
        assert_eq!(store.library().unwrap()[0].title.as_deref(), Some("Old"));
        drop(store);
        std::fs::remove_dir_all(dir).ok();
    }
}
