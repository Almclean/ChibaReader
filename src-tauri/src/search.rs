//! Full-text search across the library (#38), with tantivy. One document per chapter (spine
//! item), holding only the book key and chapter number: the text is indexed, not stored, so
//! the index stays small. Snippets for the top results are cut at query time from the chapter
//! itself. Indexing runs in the background after scans, is incremental (each book remembers
//! the file mtime it was indexed at) and can be paused.

use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{BufReader, Read};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use quick_xml::Reader;
use quick_xml::events::Event;
use rusqlite::params;
use serde::Serialize;
use tantivy::collector::TopDocs;
use tantivy::directory::MmapDirectory;
use tantivy::query::QueryParser;
use tantivy::schema::{Field, STORED, STRING, Schema, TEXT, Value};
use tantivy::{Index, IndexReader, IndexWriter, TantivyDocument, TantivyError, Term, doc};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::store::Store;

pub const PROGRESS_EVENT: &str = "fulltext-progress";
/// Books per commit: progress is saved (and searchable) in batches.
const BATCH: usize = 20;
/// Threads extracting book text while indexing: tuned down on mobile to keep memory in bounds.
const EXTRACT_WORKERS: usize = if cfg!(mobile) { 2 } else { 4 };
const MAX_HITS: usize = 40;

/// A book waiting for its text to be indexed: key, path and file mtime.
pub type Pending = (String, String, i64);

// ---------------------------------------------------------------------------------------------
// Text extraction

/// Spine documents in reading order, one entry per spine item so positions match foliate's
/// section indexes: Some(zip path) for (X)HTML, None for anything else (e.g. SVG pages).
pub fn spine(opf: &str, opf_path: &str) -> Vec<Option<String>> {
    let mut reader = Reader::from_str(opf);
    let mut items: HashMap<String, (String, String)> = HashMap::new();
    let mut order: Vec<String> = Vec::new();
    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) | Ok(Event::Empty(e)) => {
                let name = e.local_name();
                let attr = |k: &str| {
                    e.attributes().flatten().find_map(|a| {
                        (a.key.local_name().as_ref() == k)
                            .then(|| a.normalized_value(quick_xml::XmlVersion::Implicit1_0).ok())
                            .flatten()
                            .map(|v| v.into_owned())
                    })
                };
                match name.as_ref() {
                    "item" => {
                        if let (Some(id), Some(href)) = (attr("id"), attr("href")) {
                            items.insert(id, (href, attr("media-type").unwrap_or_default()));
                        }
                    }
                    "itemref" => order.extend(attr("idref")),
                    _ => {}
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    order
        .into_iter()
        .map(|id| {
            items
                .get(&id)
                .filter(|(_, mt)| mt.contains("html"))
                .map(|(href, _)| crate::library::resolve_href(opf_path, href))
        })
        .collect()
}

/// Visible text of an (X)HTML document: tags dropped, entities decoded, head, script and
/// style skipped, whitespace collapsed.
pub fn html_text(html: &str) -> String {
    let body = html.find("<body").map_or(html, |i| &html[i..]);
    let mut out = String::with_capacity(body.len() / 2);
    let mut rest = body;
    while let Some(lt) = rest.find('<') {
        push_text(&mut out, &rest[..lt]);
        let tag = &rest[lt..];
        let lower = tag.get(..8).unwrap_or(tag).to_ascii_lowercase();
        let skip_to = if lower.starts_with("<script") {
            "</script>"
        } else if lower.starts_with("<style") {
            "</style>"
        } else if lower.starts_with("<!--") {
            "-->"
        } else {
            ">"
        };
        // Plain tags end at the next '>'; script, style and comments need their (case-
        // insensitive) closer. Never lowercase the whole rest of the document: that made long
        // chapters quadratic.
        let end = if skip_to == ">" {
            tag.find('>')
        } else {
            find_ignore_case(tag, skip_to)
        };
        match end {
            Some(end) => {
                // Block-ish boundaries separate words.
                out.push(' ');
                rest = &tag[end + skip_to.len()..];
            }
            None => {
                rest = "";
            }
        }
    }
    push_text(&mut out, rest);
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Byte offset of an ASCII needle in a haystack, ignoring ASCII case.
fn find_ignore_case(haystack: &str, needle: &str) -> Option<usize> {
    let (h, n) = (haystack.as_bytes(), needle.as_bytes());
    h.windows(n.len()).position(|w| w.eq_ignore_ascii_case(n))
}

fn push_text(out: &mut String, s: &str) {
    let mut rest = s;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        let after = &rest[amp + 1..];
        match after.find(';').filter(|&i| i <= 10) {
            Some(semi) => {
                let name = &after[..semi];
                let decoded = match name {
                    "amp" => Some('&'),
                    "lt" => Some('<'),
                    "gt" => Some('>'),
                    "quot" => Some('"'),
                    "apos" => Some('\''),
                    "nbsp" => Some(' '),
                    n if n.starts_with("#x") || n.starts_with("#X") => {
                        u32::from_str_radix(&n[2..], 16)
                            .ok()
                            .and_then(char::from_u32)
                    }
                    n if n.starts_with('#') => n[1..].parse().ok().and_then(char::from_u32),
                    _ => None,
                };
                if let Some(c) = decoded {
                    out.push(c);
                }
                rest = &after[semi + 1..];
            }
            None => {
                out.push('&');
                rest = after;
            }
        }
    }
    out.push_str(rest);
}

fn read_entry(zip: &mut zip::ZipArchive<BufReader<File>>, name: &str) -> Option<String> {
    let mut entry = zip.by_name(name).ok()?;
    if entry.size() > 32 * 1024 * 1024 {
        return None;
    }
    let mut buf = Vec::with_capacity(entry.size() as usize);
    entry.read_to_end(&mut buf).ok()?;
    Some(String::from_utf8_lossy(&buf).into_owned())
}

/// An open EPUB and its spine (see `spine`).
type OpenSpine = (zip::ZipArchive<BufReader<File>>, Vec<Option<String>>);

fn open_spine(path: &Path) -> Option<OpenSpine> {
    let mut zip = zip::ZipArchive::new(BufReader::new(File::open(path).ok()?)).ok()?;
    let container = read_entry(&mut zip, "META-INF/container.xml")?;
    let opf_path = container
        .split("full-path=")
        .nth(1)?
        .trim_start_matches(['"', '\''])
        .split(['"', '\''])
        .next()?
        .to_owned();
    let opf = read_entry(&mut zip, &opf_path)?;
    let docs = spine(&opf, &opf_path);
    Some((zip, docs))
}

/// The text of every chapter, in spine order (index = foliate's section index).
pub fn section_texts(path: &Path) -> Option<Vec<String>> {
    if crate::pdf::looks_like_pdf(path).unwrap_or(false) {
        return crate::pdf::extract_pdf_pages(path);
    }
    let (mut zip, docs) = open_spine(path)?;
    Some(
        docs.iter()
            .map(|d| {
                d.as_deref()
                    .and_then(|d| read_entry(&mut zip, d))
                    .map(|h| html_text(&h))
                    .unwrap_or_default()
            })
            .collect(),
    )
}

fn section_text(path: &Path, section: usize) -> Option<String> {
    if crate::pdf::looks_like_pdf(path).unwrap_or(false) {
        return crate::pdf::extract_pdf_pages(path)?
            .into_iter()
            .nth(section);
    }
    let (mut zip, docs) = open_spine(path)?;
    read_entry(&mut zip, docs.get(section)?.as_deref()?).map(|h| html_text(&h))
}

/// Fold text for matching like the reader's accent-insensitive search: decompose, drop
/// combining marks, and lowercase unless case matters.
pub fn fold(text: &str, match_case: bool) -> String {
    use unicode_normalization::UnicodeNormalization;
    use unicode_normalization::char::is_combining_mark;
    let stripped = text.nfd().filter(|c| !is_combining_mark(*c));
    if match_case {
        stripped.collect()
    } else {
        stripped.flat_map(char::to_lowercase).collect()
    }
}

/// A file's size and modified time, to tell whether a cached copy of its text is current.
type FileStamp = (u64, Option<std::time::SystemTime>);

/// A book's chapter texts, with the file they came from as it was then.
type CachedBook = (PathBuf, FileStamp, Arc<Vec<String>>);

/// The chapter texts of the book searched last. In-book search asks again as the reader types,
/// and each query would otherwise unzip and strip every chapter of the book again.
static LAST_BOOK: Mutex<Option<CachedBook>> = Mutex::new(None);

/// `section_texts`, served from `LAST_BOOK` while the file is unchanged.
fn cached_section_texts(path: &Path) -> Option<Arc<Vec<String>>> {
    let md = std::fs::metadata(path).ok()?;
    let stamp = (md.len(), md.modified().ok());
    if let Some((p, s, texts)) = &*LAST_BOOK.lock().unwrap()
        && p == path
        && *s == stamp
    {
        return Some(texts.clone());
    }
    // Extracted without the lock held: another book's search needn't wait for this one.
    let texts = Arc::new(section_texts(path)?);
    *LAST_BOOK.lock().unwrap() = Some((path.to_owned(), stamp, texts.clone()));
    Some(texts)
}

/// Chapters (section indexes) whose text contains `query`, for narrowing in-book search to
/// chapters that can match (#41). Whitespace in the query matches any run of whitespace.
pub fn sections_containing(
    path: &Path,
    query: &str,
    match_case: bool,
    match_diacritics: bool,
) -> Option<Vec<usize>> {
    if query.trim().is_empty() {
        return Some(Vec::new());
    }
    let texts = cached_section_texts(path)?;
    Some(matching_sections(
        &texts,
        query,
        match_case,
        match_diacritics,
    ))
}

/// Indexes of the chapter texts that contain `query` (see `sections_containing`).
pub fn matching_sections(
    texts: &[String],
    query: &str,
    match_case: bool,
    match_diacritics: bool,
) -> Vec<usize> {
    let norm = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ");
    let needle = norm(query);
    if needle.is_empty() {
        return Vec::new();
    }
    let prep = |s: &str| match (match_case, match_diacritics) {
        (true, true) => s.to_owned(),
        (false, true) => s.to_lowercase(),
        (case, false) => fold(s, case),
    };
    let needle = prep(&needle);
    texts
        .iter()
        .enumerate()
        .filter(|(_, t)| !t.is_empty() && prep(t).contains(&needle))
        .map(|(i, _)| i)
        .collect()
}

#[tauri::command]
pub async fn book_search_sections(
    path: String,
    query: String,
    match_case: bool,
    match_diacritics: bool,
) -> Result<Vec<usize>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        sections_containing(Path::new(&path), &query, match_case, match_diacritics)
            .ok_or_else(|| "unreadable book".to_owned())
    })
    .await
    .map_err(err)?
}

/// A short excerpt around the first occurrence of any query word.
pub fn snippet(text: &str, query: &str) -> String {
    const SIDE: usize = 80;
    let at = query
        .split_whitespace()
        .map(|w| {
            w.trim_matches(|c: char| !c.is_alphanumeric())
                .to_lowercase()
        })
        .filter(|w| !w.is_empty())
        .filter_map(|w| find_lowercase(text, &w))
        .min();
    let Some(at) = at else {
        return text.chars().take(SIDE * 2).collect();
    };
    // Only the window around the match is walked, never the whole chapter.
    let start = text[..at]
        .char_indices()
        .rev()
        .nth(SIDE - 1)
        .map_or(0, |(i, _)| i);
    let end = text[at..]
        .char_indices()
        .nth(SIDE)
        .map_or(text.len(), |(i, _)| at + i);
    let mut s = text[start..end].to_owned();
    if start > 0 {
        s = format!("…{}", s.split_once(' ').map_or(s.as_str(), |(_, r)| r));
    }
    if end < text.len() {
        s = format!("{}…", s.rsplit_once(' ').map_or(s.as_str(), |(l, _)| l));
    }
    s
}

/// Byte offset in `text` of the first place that, lowercased, reads `needle` (already
/// lowercase). Lowercases as it goes rather than copying the whole chapter.
fn find_lowercase(text: &str, needle: &str) -> Option<usize> {
    let first = needle.chars().next()?;
    text.char_indices().find_map(|(i, c)| {
        if c.to_lowercase().next() != Some(first) {
            return None;
        }
        let mut hay = text[i..].chars().flat_map(char::to_lowercase);
        needle.chars().all(|n| hay.next() == Some(n)).then_some(i)
    })
}

// ---------------------------------------------------------------------------------------------
// Index

struct Fields {
    key: Field,
    section: Field,
    text: Field,
}

pub struct Search {
    index: Index,
    reader: IndexReader,
    writer: Mutex<IndexWriter>,
    fields: Fields,
    running: AtomicBool,
    paused: AtomicBool,
    /// False when the index on disk can't be used this session (see `open_or_recover`): queries
    /// find nothing and the indexer stays off, so no book gets marked as indexed.
    enabled: bool,
}

/// The index schema: one document per chapter, text indexed but not stored.
fn schema() -> (Schema, Fields) {
    let mut sb = Schema::builder();
    let key = sb.add_text_field("key", STRING | STORED);
    let section = sb.add_u64_field("section", STORED);
    let text = sb.add_text_field("text", TEXT);
    (sb.build(), Fields { key, section, text })
}

/// Record a recovery on stderr and beside the index. Windows release builds have no console,
/// and these failures are rare enough that the note is the only evidence of what happened.
fn log_recovery(dir: &Path, message: &str) {
    use std::io::Write;
    eprintln!("search index: {message}");
    let line = format!("{} {message}\n", crate::store::now());
    let _ = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.with_extension("log"))
        .and_then(|mut f| f.write_all(line.as_bytes()));
}

impl Search {
    pub fn open(dir: &Path) -> tantivy::Result<Self> {
        std::fs::create_dir_all(dir)?;
        let (schema, fields) = schema();
        let index = Index::open_or_create(MmapDirectory::open(dir)?, schema)?;
        Self::from_index(index, fields, true)
    }

    /// Open, giving a previous run that is still exiting a moment to release the writer lock.
    fn open_waiting_for_lock(dir: &Path) -> tantivy::Result<Self> {
        let mut attempts = 0;
        loop {
            match Self::open(dir) {
                Err(TantivyError::LockFailure(..)) if attempts < 10 => {
                    attempts += 1;
                    std::thread::sleep(std::time::Duration::from_millis(100));
                }
                result => return result,
            }
        }
    }

    fn from_index(index: Index, fields: Fields, enabled: bool) -> tantivy::Result<Self> {
        let writer = if cfg!(mobile) {
            index.writer_with_num_threads(1, 15_000_000)?
        } else {
            index.writer(40_000_000)?
        };
        let reader = index.reader()?;
        Ok(Self {
            index,
            reader,
            writer: Mutex::new(writer),
            fields,
            running: AtomicBool::new(false),
            paused: AtomicBool::new(false),
            enabled,
        })
    }

    /// An empty in-memory stand-in, so the app runs without full-text search this session.
    fn disabled() -> tantivy::Result<Self> {
        let (schema, fields) = schema();
        Self::from_index(Index::create_in_ram(schema), fields, false)
    }

    /// Open the index at `dir`, rebuilding it if it is unusable. The index is derived from the
    /// books, so losing it must only ever cost a re-index, never the app. Errors only if not
    /// even an in-memory index can be created.
    pub fn open_or_recover(dir: &Path, store: &Store) -> tantivy::Result<Self> {
        // No meta.json means a first run or a folder deleted by hand. Either way the index will
        // be empty, so no book can count as indexed.
        if !dir.join("meta.json").is_file()
            && let Err(e) = store.fts_reset()
        {
            log_recovery(dir, &format!("could not reset indexing progress: {e}"));
        }
        let failure = match Self::open_waiting_for_lock(dir) {
            Ok(search) => return Ok(search),
            Err(e) => e,
        };
        // Another writer holds the index, so it isn't damaged: leave it for the next launch.
        if matches!(failure, TantivyError::LockFailure(..)) {
            log_recovery(
                dir,
                &format!("in use, search is off this session: {failure}"),
            );
            return Self::disabled();
        }
        log_recovery(dir, &format!("could not open, rebuilding: {failure}"));
        // Progress goes first. A crash after it only repeats this recovery, while the other
        // order could leave an empty index that every book claims to be in.
        let rebuilt = store
            .fts_reset()
            .map_err(|e| e.to_string())
            .and_then(|()| std::fs::remove_dir_all(dir).map_err(|e| e.to_string()))
            .and_then(|()| Self::open(dir).map_err(|e| e.to_string()));
        match rebuilt {
            Ok(search) => Ok(search),
            Err(e) => {
                log_recovery(
                    dir,
                    &format!("rebuild failed, search is off this session: {e}"),
                );
                Self::disabled()
            }
        }
    }

    /// Take a deleted book's text out of the index.
    pub fn remove_book(&self, key: &str) -> tantivy::Result<()> {
        let mut writer = self.writer.lock().unwrap();
        writer.delete_term(Term::from_field_text(self.fields.key, key));
        writer.commit()?;
        Ok(())
    }

    fn add_book(&self, writer: &IndexWriter, key: &str, texts: &[String]) -> tantivy::Result<()> {
        let f = &self.fields;
        writer.delete_term(Term::from_field_text(f.key, key));
        for (i, t) in texts.iter().enumerate().filter(|(_, t)| !t.is_empty()) {
            writer.add_document(doc!(f.key => key, f.section => i as u64, f.text => t.as_str()))?;
        }
        Ok(())
    }

    /// Best-matching chapters, at most one per book, best first.
    pub fn query(&self, q: &str) -> tantivy::Result<Vec<(String, usize, f32)>> {
        self.reader.reload()?;
        let searcher = self.reader.searcher();
        let mut parser = QueryParser::for_index(&self.index, vec![self.fields.text]);
        parser.set_conjunction_by_default();
        let (query, _) = parser.parse_query_lenient(q);
        let top = searcher.search(&query, &TopDocs::with_limit(400).order_by_score())?;
        let mut seen = std::collections::HashSet::new();
        let mut hits = Vec::new();
        for (score, addr) in top {
            let d: TantivyDocument = searcher.doc(addr)?;
            let key = d
                .get_first(self.fields.key)
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .to_owned();
            let section = d
                .get_first(self.fields.section)
                .and_then(|v| v.as_u64())
                .unwrap_or(0) as usize;
            if seen.insert(key.clone()) {
                hits.push((key, section, score));
            }
        }
        Ok(hits)
    }
}

// ---------------------------------------------------------------------------------------------
// Store

impl Store {
    /// Every book whose text needs (re)indexing (indexed and changed since last time), most
    /// recently opened first. Files are not checked: some may be missing.
    pub fn fts_pending(&self) -> rusqlite::Result<Vec<Pending>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(
            "SELECT key, path, mtime FROM books
             WHERE mtime IS NOT NULL AND removed_at IS NULL
               AND (fts_mtime IS NULL OR fts_mtime != mtime)
             ORDER BY opened_at DESC, added_at DESC",
        )?;
        stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
            .collect()
    }

    /// Up to `limit` books whose text needs (re)indexing and whose file is present. (`kick`
    /// works through `fts_pending` instead, so it doesn't re-read the list every batch.)
    #[cfg(test)]
    pub fn fts_todo(&self, limit: usize) -> rusqlite::Result<Vec<Pending>> {
        // Stats run after the lock is released, and only until `limit` are found.
        Ok(self
            .fts_pending()?
            .into_iter()
            .filter(|(_, p, _)| Path::new(p).is_file())
            .take(limit)
            .collect())
    }

    pub fn fts_done(&self, done: &[(String, i64)]) -> rusqlite::Result<()> {
        let conn = self.conn();
        let tx = conn.unchecked_transaction()?;
        for (key, mtime) in done {
            tx.execute(
                "UPDATE books SET fts_mtime = ?2 WHERE key = ?1",
                params![key, mtime],
            )?;
        }
        tx.commit()
    }

    /// Forget what has been indexed, so every book is indexed again.
    pub fn fts_reset(&self) -> rusqlite::Result<()> {
        self.conn()
            .execute("UPDATE books SET fts_mtime = NULL", [])?;
        Ok(())
    }

    pub fn fts_counts(&self) -> rusqlite::Result<(i64, i64)> {
        self.conn().query_row(
            "SELECT COUNT(*) FILTER (WHERE fts_mtime IS NOT NULL AND fts_mtime = mtime),
                    COUNT(*) FILTER (WHERE mtime IS NOT NULL) FROM books WHERE removed_at IS NULL",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
    }

    fn path_of(&self, key: &str) -> Option<String> {
        self.conn()
            .query_row("SELECT path FROM books WHERE key = ?1", [key], |r| r.get(0))
            .ok()
    }
}

// ---------------------------------------------------------------------------------------------
// Background indexing

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub indexed: i64,
    pub total: i64,
    pub running: bool,
    pub paused: bool,
}

fn status<R: tauri::Runtime>(app: &AppHandle<R>) -> Status {
    let search = app.state::<Search>();
    let (indexed, total) = app.state::<Store>().fts_counts().unwrap_or((0, 0));
    Status {
        indexed,
        total,
        running: search.running.load(Ordering::Relaxed),
        paused: search.paused.load(Ordering::Relaxed),
    }
}

/// Index the next batch of books. Returns how many were processed.
#[cfg(test)]
pub fn index_batch(search: &Search, store: &Store) -> tantivy::Result<usize> {
    let todo = store.fts_todo(BATCH).unwrap_or_default();
    index_books(search, store, &todo)
}

/// Index these books' text, extracting it on a few threads. Stops starting new books once
/// paused. Returns how many were processed (a prefix of `todo`).
fn index_books(search: &Search, store: &Store, todo: &[Pending]) -> tantivy::Result<usize> {
    if todo.is_empty() {
        return Ok(0);
    }
    let workers = std::thread::available_parallelism()
        .map_or(2, |n| n.get())
        .clamp(1, EXTRACT_WORKERS)
        .min(todo.len());
    let next = AtomicUsize::new(0);
    let stop = AtomicBool::new(false);
    let (next, stop) = (&next, &stop);
    let mut done = Vec::new();
    let mut failure = None;
    std::thread::scope(|s| {
        let (tx, rx) = std::sync::mpsc::channel();
        for _ in 0..workers {
            let tx = tx.clone();
            s.spawn(move || {
                while !stop.load(Ordering::Relaxed) && !search.paused.load(Ordering::Relaxed) {
                    let i = next.fetch_add(1, Ordering::Relaxed);
                    let Some((_, path, _)) = todo.get(i) else {
                        break;
                    };
                    // Unreadable books are marked done too, so they are not retried every pass.
                    let texts = section_texts(Path::new(path)).unwrap_or_default();
                    if tx.send((i, texts)).is_err() {
                        break;
                    }
                }
            });
        }
        drop(tx);
        // Each book is added as it arrives, holding the writer only briefly, so at most a few
        // books' text is in memory and removing a book never waits on extraction.
        for (i, texts) in rx {
            if failure.is_some() {
                continue;
            }
            let (key, _, mtime) = &todo[i];
            match search.add_book(&search.writer.lock().unwrap(), key, &texts) {
                Ok(()) => done.push((key.clone(), *mtime)),
                Err(e) => {
                    stop.store(true, Ordering::Relaxed);
                    failure = Some(e);
                }
            }
        }
    });
    if let Some(e) = failure {
        return Err(e);
    }
    if done.is_empty() {
        return Ok(0);
    }
    search.writer.lock().unwrap().commit()?;
    let _ = store.fts_done(&done);
    Ok(done.len())
}

/// Start the background indexer if it isn't running (after scans and at startup).
pub fn kick<R: tauri::Runtime>(app: &AppHandle<R>) {
    let search = app.state::<Search>();
    if !search.enabled
        || search.paused.load(Ordering::Relaxed)
        || search.running.swap(true, Ordering::AcqRel)
    {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let search = app.state::<Search>();
        let store = app.state::<Store>();
        let paused = || search.paused.load(Ordering::Relaxed);
        // The pending list is read once and worked through in batches, then read again for books
        // added meanwhile. Books tried this run (missing files included) are not tried again, so
        // each run ends.
        let mut tried: HashSet<String> = HashSet::new();
        'run: loop {
            let pending: Vec<Pending> = store
                .fts_pending()
                .unwrap_or_default()
                .into_iter()
                .filter(|(key, _, _)| !tried.contains(key))
                .collect();
            if pending.is_empty() {
                break;
            }
            for batch in pending.chunks(BATCH) {
                if paused() {
                    break 'run;
                }
                tried.extend(batch.iter().map(|(key, _, _)| key.clone()));
                let present: Vec<Pending> = batch
                    .iter()
                    .filter(|(_, path, _)| Path::new(path).is_file())
                    .cloned()
                    .collect();
                match index_books(&search, &store, &present) {
                    Ok(_) if paused() => break 'run,
                    Ok(n) if n > 0 => {
                        let _ = app.emit(PROGRESS_EVENT, status(&app));
                    }
                    Ok(_) => {}
                    Err(_) => break 'run,
                }
            }
        }
        search.running.store(false, Ordering::Release);
        let _ = app.emit(PROGRESS_EVENT, status(&app));
    });
}

// ---------------------------------------------------------------------------------------------
// Commands

#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    pub key: String,
    /// foliate section (spine) index of the best-matching chapter.
    pub section: usize,
    pub snippet: String,
    pub score: f32,
}

fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

pub fn search_library(search: &Search, store: &Store, query: &str) -> Result<Vec<Hit>, String> {
    if query.trim().chars().count() < 2 {
        return Ok(Vec::new());
    }
    // Books that left the library may still be in the index until reindexed: skip them.
    let found: Vec<(String, usize, f32, PathBuf)> = search
        .query(query)
        .map_err(err)?
        .into_iter()
        .filter_map(|(key, section, score)| {
            let path = PathBuf::from(store.path_of(&key)?);
            path.is_file().then_some((key, section, score, path))
        })
        .take(MAX_HITS)
        .collect();
    // Snippets need each chapter's text: read the books in parallel.
    let workers = std::thread::available_parallelism()
        .map_or(4, |n| n.get())
        .clamp(1, 8);
    let chunk = found.len().div_ceil(workers).max(1);
    let snippets: Vec<String> = std::thread::scope(|s| {
        let handles: Vec<_> = found
            .chunks(chunk)
            .map(|part| {
                s.spawn(move || {
                    part.iter()
                        .map(|(_, section, _, path)| {
                            snippet(&section_text(path, *section).unwrap_or_default(), query)
                        })
                        .collect::<Vec<_>>()
                })
            })
            .collect();
        handles
            .into_iter()
            .flat_map(|h| h.join().unwrap_or_default())
            .collect()
    });
    Ok(found
        .into_iter()
        .zip(snippets)
        .map(|((key, section, score, _), snippet)| Hit {
            key,
            section,
            snippet,
            score,
        })
        .collect())
}

#[tauri::command]
pub async fn fulltext_search<R: tauri::Runtime>(
    app: AppHandle<R>,
    query: String,
) -> Result<Vec<Hit>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        search_library(&app.state::<Search>(), &app.state::<Store>(), &query)
    })
    .await
    .map_err(err)?
}

/// Off the main thread (`async`): it counts rows in the store.
#[tauri::command(async)]
pub fn fulltext_status<R: tauri::Runtime>(app: AppHandle<R>) -> Status {
    status(&app)
}

#[tauri::command]
pub fn fulltext_pause<R: tauri::Runtime>(
    app: AppHandle<R>,
    paused: bool,
    search: State<'_, Search>,
) -> Status {
    search.paused.store(paused, Ordering::Relaxed);
    if !paused {
        kick(&app);
    }
    status(&app)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::{index_file, tests::write_epub};

    #[test]
    fn extracts_visible_text_in_spine_order() {
        let html = r#"<html><head><title>T</title><style>p{}</style></head><body>
            <h1>Chapter&nbsp;One</h1><p>Fish &amp; chips &#8212; caf&#xe9;<!-- note --></p>
            <script>var x = "<p>no</p>";</script><p>end</p></body></html>"#;
        assert_eq!(html_text(html), "Chapter One Fish & chips — café end");
        let opf = r#"<package><manifest>
            <item id="b" href="text/b.xhtml" media-type="application/xhtml+xml"/>
            <item id="a" href="text/a%20one.xhtml" media-type="application/xhtml+xml"/>
            <item id="img" href="c.png" media-type="image/png"/>
        </manifest><spine><itemref idref="a"/><itemref idref="b"/><itemref idref="img"/></spine></package>"#;
        assert_eq!(
            spine(opf, "OEBPS/content.opf"),
            [
                Some("OEBPS/text/a one.xhtml".to_owned()),
                Some("OEBPS/text/b.xhtml".to_owned()),
                None
            ],
            "non-HTML spine items keep their place so indexes match foliate's sections"
        );
        assert_eq!(fold("Café NAÏVE", false), "cafe naive");
        assert_eq!(fold("Café", true), "Cafe");
    }

    #[test]
    fn snippets_centre_on_the_match() {
        let text = format!(
            "{} the white whale surfaced {}",
            "word ".repeat(40),
            "tail ".repeat(40)
        );
        let s = snippet(&text, "WHALE");
        assert!(s.contains("white whale surfaced"), "{s}");
        assert!(s.starts_with('…') && s.ends_with('…'));
        assert_eq!(snippet("short text", "absent").as_str(), "short text");
        // Case-insensitive beyond ASCII, and the window counts characters, not bytes.
        let text = format!("{} L'ÉCOLE est fermée {}", "é ".repeat(60), "à ".repeat(60));
        let s = snippet(&text, "école");
        assert!(s.contains("ÉCOLE est fermée"), "{s}");
        assert!(s.starts_with('…') && s.ends_with('…'));
        assert!(s.chars().count() <= 162, "{s}");
        assert_eq!(snippet("Whale", "whale"), "Whale");
    }

    #[test]
    fn matching_sections_follow_the_match_options() {
        let texts = vec![
            "Le Café de Flore".to_owned(),
            String::new(),
            "cafe society".to_owned(),
        ];
        assert_eq!(matching_sections(&texts, "café", false, true), [0]);
        assert_eq!(matching_sections(&texts, "CAFE", false, false), [0, 2]);
        assert_eq!(matching_sections(&texts, "Cafe", true, false), [0]);
        assert_eq!(
            matching_sections(&texts, " cafe   society", false, true),
            [2]
        );
        assert!(matching_sections(&texts, "  ", false, false).is_empty());
    }

    #[test]
    fn in_book_search_rereads_a_book_only_when_it_changes() {
        let dir = std::env::temp_dir().join(format!(
            "chiba-sections-{}-{}",
            std::process::id(),
            crate::store::now()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("book.epub");
        add_chapter(&p, "the albatross circled the ship");
        assert_eq!(
            sections_containing(&p, "albatross", false, false),
            Some(vec![0])
        );
        assert_eq!(sections_containing(&p, "ship", false, false), Some(vec![0]));
        add_chapter(&p, "a quiet archive of maps and more maps");
        assert_eq!(
            sections_containing(&p, "albatross", false, false),
            Some(vec![]),
            "a changed file is read again"
        );
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn indexes_batches_in_parallel_and_skips_missing_files() {
        let dir = std::env::temp_dir().join(format!(
            "chiba-fts-batch-{}-{}",
            std::process::id(),
            crate::store::now()
        ));
        let covers = dir.join("covers");
        std::fs::create_dir_all(&covers).unwrap();
        let store = Store::in_memory();
        let search = Search::open(&dir.join("index")).unwrap();
        for i in 0..7 {
            let p = dir.join(format!("b{i}.epub"));
            write_epub(&p, &format!("b{i}"), None);
            add_chapter(&p, &format!("chapter word{i} lighthouse"));
            assert!(index_file(&store, &covers, None, &p));
        }
        std::fs::remove_file(dir.join("b3.epub")).unwrap();
        assert_eq!(store.fts_pending().unwrap().len(), 7);
        assert_eq!(store.fts_todo(100).unwrap().len(), 6, "missing files wait");
        assert_eq!(index_batch(&search, &store).unwrap(), 6);
        assert_eq!(index_batch(&search, &store).unwrap(), 0);
        assert_eq!(
            store.fts_pending().unwrap().len(),
            1,
            "only the missing book"
        );
        assert_eq!(
            search_library(&search, &store, "lighthouse").unwrap().len(),
            6
        );
        assert_eq!(search_library(&search, &store, "word5").unwrap().len(), 1);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn indexes_books_incrementally_and_finds_chapters() {
        let dir = std::env::temp_dir().join(format!("chiba-fts-{}", crate::store::now()));
        let covers = dir.join("covers");
        std::fs::create_dir_all(&covers).unwrap();
        let store = Store::in_memory();
        let search = Search::open(&dir.join("index")).unwrap();
        for (name, body) in [
            ("a", "the albatross circled the ship"),
            ("b", "a quiet archive of maps"),
        ] {
            let p = dir.join(format!("{name}.epub"));
            write_epub(&p, name, None);
            // write_epub has no chapters: add one with the given text.
            add_chapter(&p, body);
            assert!(index_file(&store, &covers, None, &p));
        }
        assert_eq!(store.fts_counts().unwrap(), (0, 2));
        assert_eq!(index_batch(&search, &store).unwrap(), 2);
        assert_eq!(store.fts_counts().unwrap(), (2, 2));
        assert_eq!(
            index_batch(&search, &store).unwrap(),
            0,
            "nothing left: incremental"
        );

        let hits = search_library(&search, &store, "albatross ship").unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].section, 0);
        assert!(hits[0].snippet.contains("albatross"));
        assert!(
            search_library(&search, &store, "albatross maps")
                .unwrap()
                .is_empty(),
            "all words must match"
        );

        search.paused.store(true, Ordering::Relaxed);
        store
            .conn()
            .execute("UPDATE books SET fts_mtime = NULL", [])
            .unwrap();
        assert_eq!(index_batch(&search, &store).unwrap(), 0, "paused");
        std::fs::remove_dir_all(dir).ok();
    }

    /// A store with two indexed books (nothing in full-text search yet), in a fresh folder.
    fn two_books(test: &str) -> (PathBuf, Store) {
        let dir = std::env::temp_dir().join(format!(
            "chiba-fts-{test}-{}-{}",
            std::process::id(),
            crate::store::now()
        ));
        let covers = dir.join("covers");
        std::fs::create_dir_all(&covers).unwrap();
        let store = Store::in_memory();
        for (name, body) in [
            ("a", "the albatross circled the ship"),
            ("b", "a quiet archive of maps"),
        ] {
            let p = dir.join(format!("{name}.epub"));
            write_epub(&p, name, None);
            add_chapter(&p, body);
            assert!(index_file(&store, &covers, None, &p));
        }
        (dir, store)
    }

    /// The first file in the index folder with this extension.
    fn segment_file(index: &Path, extension: &str) -> PathBuf {
        std::fs::read_dir(index)
            .unwrap()
            .flatten()
            .map(|e| e.path())
            .find(|p| p.extension().is_some_and(|x| x == extension))
            .unwrap()
    }

    #[test]
    fn rebuilds_an_index_whose_meta_references_a_missing_segment() {
        let (dir, store) = two_books("missing-segment");
        let index = dir.join("index");
        let search = Search::open(&index).unwrap();
        assert_eq!(index_batch(&search, &store).unwrap(), 2);
        assert_eq!(store.fts_counts().unwrap(), (2, 2));
        drop(search);

        std::fs::remove_file(segment_file(&index, "term")).unwrap();
        assert!(Search::open(&index).is_err(), "the damage must be real");

        let search = Search::open_or_recover(&index, &store).unwrap();
        assert!(search.enabled);
        assert_eq!(
            store.fts_counts().unwrap(),
            (0, 2),
            "every book must be indexed again, or the new index stays empty"
        );
        assert_eq!(index_batch(&search, &store).unwrap(), 2);
        assert_eq!(
            search_library(&search, &store, "albatross").unwrap().len(),
            1,
            "the rebuilt index finds the old books"
        );
        drop(search);
        assert!(
            std::fs::read_to_string(index.with_extension("log"))
                .unwrap()
                .contains("rebuilding"),
            "recovery leaves a note"
        );
        assert!(
            Search::open(&index).is_ok(),
            "the rebuilt index opens normally on the next launch"
        );
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn reindexes_after_the_index_folder_is_deleted_by_hand() {
        let (dir, store) = two_books("deleted-folder");
        let index = dir.join("index");
        let search = Search::open(&index).unwrap();
        index_batch(&search, &store).unwrap();
        drop(search);

        std::fs::remove_dir_all(&index).unwrap();
        let search = Search::open_or_recover(&index, &store).unwrap();
        assert_eq!(index_batch(&search, &store).unwrap(), 2);
        assert_eq!(
            search_library(&search, &store, "albatross").unwrap().len(),
            1
        );
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn a_healthy_index_keeps_its_progress() {
        let (dir, store) = two_books("healthy");
        let index = dir.join("index");
        let search = Search::open(&index).unwrap();
        index_batch(&search, &store).unwrap();
        drop(search);

        let search = Search::open_or_recover(&index, &store).unwrap();
        assert!(search.enabled);
        assert_eq!(store.fts_counts().unwrap(), (2, 2));
        assert_eq!(index_batch(&search, &store).unwrap(), 0);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn leaves_an_index_held_by_another_writer_alone() {
        let (dir, store) = two_books("locked");
        let index = dir.join("index");
        let holder = Search::open(&index).unwrap();
        index_batch(&holder, &store).unwrap();

        let search = Search::open_or_recover(&index, &store).unwrap();
        assert!(!search.enabled, "search is off rather than rebuilt");
        assert_eq!(store.fts_counts().unwrap(), (2, 2), "progress is kept");
        assert!(
            search_library(&search, &store, "albatross")
                .unwrap()
                .is_empty()
        );
        assert_eq!(
            search_library(&holder, &store, "albatross").unwrap().len(),
            1,
            "the holder's index is intact"
        );
        drop(holder);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn starts_without_search_if_the_index_cannot_be_replaced() {
        let (dir, store) = two_books("unreplaceable");
        // A file where the folder should be: open fails, and so does removing a directory.
        let index = dir.join("index");
        std::fs::write(&index, b"not a folder").unwrap();

        let search = Search::open_or_recover(&index, &store).unwrap();
        assert!(!search.enabled);
        assert!(
            search_library(&search, &store, "albatross")
                .unwrap()
                .is_empty()
        );
        std::fs::remove_dir_all(dir).ok();
    }

    /// Local only: index the private corpus and time searches (counts only, never text).
    ///   CHIBA_CORPUS=... cargo test --release --manifest-path src-tauri/Cargo.toml fts_corpus -- --ignored --nocapture
    #[test]
    #[ignore]
    fn fts_corpus() {
        let Ok(root) = std::env::var("CHIBA_CORPUS") else {
            return;
        };
        let dir = std::env::temp_dir().join(format!("chiba-fts-corpus-{}", crate::store::now()));
        let covers = dir.join("covers");
        std::fs::create_dir_all(&covers).unwrap();
        let store = Store::in_memory();
        let search = Search::open(&dir.join("index")).unwrap();
        let folder = store.add_folder(&root).unwrap();
        for e in std::fs::read_dir(&root).unwrap().flatten() {
            if e.path().extension().is_some_and(|x| x == "epub") {
                index_file(&store, &covers, Some(folder.id), &e.path());
            }
        }
        let t = std::time::Instant::now();
        while index_batch(&search, &store).unwrap() > 0 {}
        let build = t.elapsed();
        let size: u64 = walkdir::WalkDir::new(dir.join("index"))
            .into_iter()
            .flatten()
            .filter_map(|e| e.metadata().ok())
            .map(|m| m.len())
            .sum();
        for q in [
            "time",
            "quantum",
            "starship engine",
            "the",
            "love and war",
            "xyzzyq",
        ] {
            let t = std::time::Instant::now();
            let hits = search_library(&search, &store, q).unwrap();
            println!(
                "query {:>16} -> {:>3} hits in {:>5.1?}",
                format!("{q:?}"),
                hits.len(),
                t.elapsed()
            );
        }
        println!(
            "indexed {:?} books in {build:.1?}; index {} MB",
            store.fts_counts().unwrap(),
            size / 1_000_000
        );
        std::fs::remove_dir_all(dir).ok();
    }

    /// Local only: time the in-book search pre-filter on one big book (counts only).
    ///   BIG_BOOK=... cargo test --release --manifest-path src-tauri/Cargo.toml prefilter_big -- --ignored --nocapture
    #[test]
    #[ignore]
    fn prefilter_big() {
        let Ok(book) = std::env::var("BIG_BOOK") else {
            return;
        };
        for q in ["the", "quintessential", "whale", "Café"] {
            let t = std::time::Instant::now();
            let s = sections_containing(Path::new(&book), q, false, false).unwrap();
            println!(
                "prefilter {q:>16}: {:>4} sections in {:.1?}",
                s.len(),
                t.elapsed()
            );
        }
    }

    /// Rewrite a test EPUB with one chapter in its spine.
    fn add_chapter(path: &Path, body: &str) {
        use std::io::Write;
        use zip::write::SimpleFileOptions;
        let title = path.file_stem().unwrap().to_string_lossy();
        let mut zip = zip::ZipWriter::new(File::create(path).unwrap());
        let o = SimpleFileOptions::default();
        zip.start_file("mimetype", o).unwrap();
        zip.write_all(b"application/epub+zip").unwrap();
        zip.start_file("META-INF/container.xml", o).unwrap();
        zip.write_all(br#"<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>"#).unwrap();
        zip.start_file("OEBPS/content.opf", o).unwrap();
        write!(zip, r#"<package version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>{title}</dc:title></metadata><manifest><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>"#).unwrap();
        zip.start_file("OEBPS/c1.xhtml", o).unwrap();
        write!(zip, "<html><body><p>{body}</p></body></html>").unwrap();
        zip.finish().unwrap();
    }
}
