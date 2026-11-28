//! Opening book files (#13). The frontend never reads the filesystem directly: it asks Rust
//! to register a path, then loads the bytes through the `book://` protocol.

use std::collections::HashMap;
use std::fs::File;
use std::io::Read;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};

use serde::Serialize;
use tauri::http::{Request, Response, StatusCode, header};
use tauri::{AppHandle, Manager, State, UriSchemeContext, UriSchemeResponder};

use crate::store::{RecentBook, SavedBook, Store, fingerprint};

pub const SCHEME: &str = "book";

/// Books registered in this session, by id.
#[derive(Default)]
pub struct Books {
    next_id: AtomicU64,
    paths: Mutex<HashMap<String, PathBuf>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedBook {
    pub id: String,
    pub name: String,
    pub size: u64,
    /// Path to request on the `book://` protocol (`<id>/<file name>`).
    pub protocol_path: String,
    /// Content fingerprint used as the book's identity in the store (#16).
    pub key: String,
    /// Reading position and settings saved from an earlier session, if any.
    pub saved: Option<SavedBook>,
}

impl Books {
    /// The id to serve a file under. A file opened again keeps its id, so a long session of
    /// switching books doesn't grow the table.
    fn register(&self, path: PathBuf) -> String {
        let mut paths = self.paths.lock().unwrap();
        if let Some((id, _)) = paths.iter().find(|(_, p)| **p == path) {
            return id.clone();
        }
        let id = self.next_id.fetch_add(1, Ordering::Relaxed).to_string();
        paths.insert(id.clone(), path);
        id
    }
}

const ZIP_MAGIC: [u8; 4] = *b"PK\x03\x04";

fn looks_like_zip(path: &PathBuf) -> std::io::Result<bool> {
    let mut magic = [0u8; 4];
    let read = File::open(path)?.read(&mut magic)?;
    Ok(read == 4 && magic == ZIP_MAGIC)
}

/// Register a book file chosen by the user (dialog, drop or command line).
#[tauri::command]
pub fn open_book(
    path: String,
    books: State<'_, Books>,
    store: State<'_, Store>,
) -> Result<OpenedBook, String> {
    let path = PathBuf::from(path);
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "book.epub".into());
    let meta = std::fs::metadata(&path).map_err(|e| format!("Could not open “{name}”: {e}"))?;
    if !meta.is_file() {
        return Err(format!("“{name}” is not a file."));
    }
    let is_zip = looks_like_zip(&path).map_err(|e| format!("Could not read “{name}”: {e}"))?;
    let is_pdf =
        crate::pdf::looks_like_pdf(&path).map_err(|e| format!("Could not read “{name}”: {e}"))?;
    if !is_zip && !is_pdf {
        return Err(format!("“{name}” is not a readable EPUB or PDF."));
    }
    let key = fingerprint(&path).map_err(|e| format!("Could not read “{name}”: {e}"))?;
    let saved = store
        .saved(&key)
        .map_err(|e| format!("Could not read the library: {e}"))?;
    let id = books.register(path);
    Ok(OpenedBook {
        protocol_path: format!("{id}/{name}"),
        id,
        name,
        size: meta.len(),
        key,
        saved,
    })
}

fn db_err(e: rusqlite::Error) -> String {
    format!("Library store error: {e}")
}

#[tauri::command]
pub fn save_progress(
    key: String,
    cfi: String,
    fraction: f64,
    store: State<'_, Store>,
) -> Result<(), String> {
    store.save_progress(&key, &cfi, fraction).map_err(db_err)
}

/// Called once a book has actually opened: it then joins (or is refreshed in) the library.
#[tauri::command]
pub fn book_opened<R: tauri::Runtime>(
    app: AppHandle<R>,
    key: String,
    path: String,
    title: String,
    author: String,
    store: State<'_, Store>,
) -> Result<(), String> {
    store
        .record_open(&key, &path, &title, &author)
        .map_err(db_err)?;
    // Books opened from anywhere get a cover and metadata on the shelves too (#34).
    crate::library::index_opened(&app, path);
    Ok(())
}

#[tauri::command]
pub fn save_book_settings(
    key: String,
    settings: String,
    store: State<'_, Store>,
) -> Result<(), String> {
    store.save_settings(&key, &settings).map_err(db_err)
}

/// Off the main thread: each book's file is checked, and a drive may be slow or asleep.
#[tauri::command]
pub async fn recent_books<R: tauri::Runtime>(
    app: AppHandle<R>,
    limit: u32,
) -> Result<Vec<RecentBook>, String> {
    tauri::async_runtime::spawn_blocking(move || app.state::<Store>().recent(limit).map_err(db_err))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn get_pref(key: String, store: State<'_, Store>) -> Result<Option<String>, String> {
    store.pref(&key).map_err(db_err)
}

#[tauri::command]
pub fn set_pref(key: String, value: String, store: State<'_, Store>) -> Result<(), String> {
    store.set_pref(&key, &value).map_err(db_err)
}

#[derive(Default)]
struct PendingState {
    path: Option<String>,
    in_flight: usize,
}

/// A book handed to the app by the OS before the window was ready to receive it (macOS and iOS
/// deliver file-association opens as an `Opened` event, not a launch argument). Tracks in-flight
/// iOS inbox imports so `initial_book` waits instead of racing a copy of a large EPUB.
#[derive(Default)]
pub struct PendingOpen {
    state: Arc<(Mutex<PendingState>, Condvar)>,
}

#[cfg(any(target_os = "ios", test))]
pub struct PendingImportGuard {
    state: Arc<(Mutex<PendingState>, Condvar)>,
    done: bool,
}

#[cfg(any(target_os = "ios", test))]
impl PendingImportGuard {
    pub fn finish(mut self, path: Option<String>) {
        let (lock, cv) = &*self.state;
        let mut guard = lock.lock().unwrap();
        if let Some(p) = path {
            guard.path = Some(p);
        }
        guard.in_flight = guard.in_flight.saturating_sub(1);
        self.done = true;
        cv.notify_all();
    }
}

#[cfg(any(target_os = "ios", test))]
impl Drop for PendingImportGuard {
    fn drop(&mut self) {
        if !self.done {
            let (lock, cv) = &*self.state;
            let mut guard = lock.lock().unwrap();
            guard.in_flight = guard.in_flight.saturating_sub(1);
            cv.notify_all();
        }
    }
}

impl PendingOpen {
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    pub fn set(&self, path: String) {
        let (lock, cv) = &*self.state;
        lock.lock().unwrap().path = Some(path);
        cv.notify_all();
    }

    #[cfg(any(target_os = "ios", test))]
    pub fn begin_import(&self) -> PendingImportGuard {
        let (lock, _) = &*self.state;
        lock.lock().unwrap().in_flight += 1;
        PendingImportGuard {
            state: Arc::clone(&self.state),
            done: false,
        }
    }

    pub async fn take_or_wait(&self) -> Option<String> {
        {
            let (lock, _) = &*self.state;
            let mut guard = lock.lock().unwrap();
            if let Some(p) = guard.path.take() {
                return Some(p);
            }
            if guard.in_flight == 0 {
                return None;
            }
        }
        let state = Arc::clone(&self.state);
        tauri::async_runtime::spawn_blocking(move || {
            let (lock, cv) = &*state;
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(15);
            let mut guard = lock.lock().unwrap();
            loop {
                if let Some(p) = guard.path.take() {
                    return Some(p);
                }
                if guard.in_flight == 0 {
                    return None;
                }
                let Some(rem) = deadline.checked_duration_since(std::time::Instant::now()) else {
                    return guard.path.take();
                };
                let (g, timed_out) = cv.wait_timeout(guard, rem).unwrap();
                guard = g;
                if timed_out.timed_out() {
                    return guard.path.take();
                }
            }
        })
        .await
        .ok()
        .flatten()
    }
}

/// The book the app was asked to open at launch: a pending OS open (macOS/iOS) or the first
/// `.epub` launch argument (Windows/Linux file association, CLI).
#[tauri::command]
pub async fn initial_book(pending: State<'_, PendingOpen>) -> Result<Option<String>, String> {
    Ok(pending
        .take_or_wait()
        .await
        .or_else(|| first_epub_arg(std::env::args().skip(1))))
}

fn first_epub_arg(args: impl IntoIterator<Item = String>) -> Option<String> {
    args.into_iter()
        .find(|a| !a.starts_with('-') && crate::pdf::is_book_ext(std::path::Path::new(a)))
}

/// The book a second launch was asked to open (`argv` includes the program), made absolute
/// against that launch's working directory (#60).
#[cfg(desktop)]
pub fn second_launch_book(argv: Vec<String>, cwd: &str) -> Option<String> {
    let arg = first_epub_arg(argv.into_iter().skip(1))?;
    let path = std::path::Path::new(&arg);
    Some(if path.is_absolute() {
        arg
    } else {
        std::path::Path::new(cwd)
            .join(path)
            .to_string_lossy()
            .into_owned()
    })
}

fn builder(status: StatusCode, content_type: &str) -> tauri::http::response::Builder {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, content_type)
        // The webview origin differs from the protocol origin (http://book.localhost on Windows).
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        // Range reads (#76): the reader sends Range and reads Content-Range.
        .header(header::ACCESS_CONTROL_ALLOW_HEADERS, "Range")
        .header(
            header::ACCESS_CONTROL_EXPOSE_HEADERS,
            "Content-Range, Content-Length",
        )
        .header(header::ACCEPT_RANGES, "bytes")
}

fn respond(status: StatusCode, body: Vec<u8>, content_type: &str) -> Response<Vec<u8>> {
    builder(status, content_type).body(body).unwrap()
}

/// A single `bytes=start-end` range (end inclusive, or open-ended), clamped to the file.
/// Suffix ranges ("bytes=-500") and multiple ranges are not used by the reader.
pub(crate) fn parse_range(header: &str, size: u64) -> Option<(u64, u64)> {
    let spec = header.trim().strip_prefix("bytes=")?;
    if spec.contains(',') || size == 0 {
        return None;
    }
    let (a, b) = spec.split_once('-')?;
    let start: u64 = a.trim().parse().ok()?;
    let end: u64 = match b.trim() {
        "" => size - 1,
        e => e.parse::<u64>().ok()?.min(size - 1),
    };
    (start <= end).then_some((start, end))
}

/// Serve a book file, whole or one byte range (206), reading only the requested bytes.
fn serve_file(path: &std::path::Path, range: Option<&str>) -> Response<Vec<u8>> {
    use std::io::{Read, Seek, SeekFrom};
    let mime = if crate::pdf::is_pdf_ext(path) {
        "application/pdf"
    } else {
        "application/epub+zip"
    };
    let Ok(mut file) = std::fs::File::open(path) else {
        return not_found();
    };
    let size = file.metadata().map(|m| m.len()).unwrap_or(0);
    let Some((start, end)) = range.and_then(|r| parse_range(r, size)) else {
        let mut bytes = Vec::with_capacity(size as usize);
        return match file.read_to_end(&mut bytes) {
            Ok(_) => respond(StatusCode::OK, bytes, mime),
            Err(_) => not_found(),
        };
    };
    let len = (end - start + 1) as usize;
    let mut bytes = vec![0u8; len];
    if file.seek(SeekFrom::Start(start)).is_err() || file.read_exact(&mut bytes).is_err() {
        return not_found();
    }
    builder(StatusCode::PARTIAL_CONTENT, mime)
        .header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{size}"))
        .body(bytes)
        .unwrap()
}

/// Serve a cover thumbnail with an ETag (size and modified time). Scans and Calibre rewrite
/// thumbnails without the page bumping `?v=`, so covers can't be cached as immutable: the
/// webview revalidates each time and gets a 304 with no body when nothing changed.
fn serve_cover(file: &std::path::Path, if_none_match: Option<&str>) -> Response<Vec<u8>> {
    let Ok(md) = std::fs::metadata(file) else {
        return not_found();
    };
    let modified = md
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_nanos());
    let etag = format!("\"{:x}-{modified:x}\"", md.len());
    let cached = builder(StatusCode::OK, "image/jpeg")
        .header(header::CACHE_CONTROL, "no-cache")
        .header(header::ETAG, &etag);
    if if_none_match.is_some_and(|v| v.split(',').any(|t| t.trim() == etag)) {
        return cached
            .status(StatusCode::NOT_MODIFIED)
            .body(Vec::new())
            .unwrap();
    }
    match std::fs::read(file) {
        Ok(bytes) => cached.body(bytes).unwrap(),
        Err(_) => not_found(),
    }
}

fn not_found() -> Response<Vec<u8>> {
    respond(StatusCode::NOT_FOUND, Vec::new(), "text/plain")
}

/// Extract the book id from `/<id>/<name>` (or the encoded `/<id>%2F<name>` form).
fn book_id(uri_path: &str) -> Option<String> {
    let decoded = percent_decode(uri_path.trim_start_matches('/'));
    decoded
        .split('/')
        .next()
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

pub(crate) fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).ok();
            if let Some(b) = hex.and_then(|h| u8::from_str_radix(h, 16).ok()) {
                out.push(b);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// `book://` protocol handler: serves the registered file's bytes off the UI thread.
pub fn handle_protocol<R: tauri::Runtime>(
    ctx: UriSchemeContext<'_, R>,
    request: Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    let app: AppHandle<R> = ctx.app_handle().clone();
    let path = request.uri().path().to_owned();
    // CORS preflight for Range requests.
    if request.method() == tauri::http::Method::OPTIONS {
        responder.respond(respond(StatusCode::NO_CONTENT, Vec::new(), "text/plain"));
        return;
    }
    let range = request
        .headers()
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    let if_none_match = request
        .headers()
        .get(header::IF_NONE_MATCH)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    tauri::async_runtime::spawn_blocking(move || {
        // Library thumbnails (#34): /cover/<key>
        // convertFileSrc encodes the slash, so match on the decoded path.
        if let Some(key) = percent_decode(&path).strip_prefix("/cover/") {
            let dir = app.state::<crate::library::CoverDir>().0.clone();
            // "?v=n" busts the webview's image cache after a cover changes (#39).
            let key = key.split('?').next().unwrap_or(key);
            let response = match crate::library::cover_file(&dir, key) {
                Some(file) => serve_cover(&file, if_none_match.as_deref()),
                None => not_found(),
            };
            responder.respond(response);
            return;
        }
        let file = book_id(&path)
            .and_then(|id| app.state::<Books>().paths.lock().unwrap().get(&id).cloned());
        let response = match file {
            Some(p) => serve_file(&p, range.as_deref()),
            None => not_found(),
        };
        responder.respond(response);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn book_id_from_plain_and_encoded_paths() {
        assert_eq!(book_id("/3/Moby Dick.epub").as_deref(), Some("3"));
        assert_eq!(book_id("/3%2FMoby%20Dick.epub").as_deref(), Some("3"));
        assert_eq!(book_id("/"), None);
    }

    #[test]
    fn first_epub_arg_skips_flags_and_other_files() {
        let args = [
            "--flag",
            "notes.txt",
            r"C:\Books\Moby Dick.EPUB",
            "other.epub",
        ]
        .map(String::from);
        assert_eq!(
            first_epub_arg(args).as_deref(),
            Some(r"C:\Books\Moby Dick.EPUB")
        );
        assert_eq!(first_epub_arg(["--x.epub".to_string()]), None);
    }

    #[cfg(desktop)]
    #[test]
    fn second_launch_resolves_relative_books_against_its_directory() {
        let cwd = std::env::temp_dir();
        let argv = |a: &str| vec!["chibareader".to_string(), a.to_string()];
        assert_eq!(
            second_launch_book(argv("book.epub"), &cwd.to_string_lossy()),
            Some(cwd.join("book.epub").to_string_lossy().into_owned())
        );
        let abs = cwd.join("abs.epub").to_string_lossy().into_owned();
        assert_eq!(second_launch_book(argv(&abs), "/elsewhere"), Some(abs));
        // The program itself is never taken for a book, nor a launch with nothing to open.
        assert_eq!(second_launch_book(vec!["x.epub".to_string()], "/"), None);
    }

    #[test]
    fn parses_single_byte_ranges() {
        assert_eq!(parse_range("bytes=0-3", 100), Some((0, 3)));
        assert_eq!(parse_range("bytes=90-", 100), Some((90, 99)));
        assert_eq!(parse_range("bytes=90-500", 100), Some((90, 99)), "clamped");
        assert_eq!(parse_range("bytes=5-2", 100), None);
        assert_eq!(
            parse_range("bytes=0-1,5-6", 100),
            None,
            "multi-range unsupported"
        );
        assert_eq!(parse_range("items=0-3", 100), None);
        assert_eq!(parse_range("bytes=0-0", 0), None, "empty file");
    }

    #[test]
    fn serves_only_the_requested_bytes() {
        let p = std::env::temp_dir().join(format!("chiba-range-{}.epub", crate::store::now()));
        std::fs::write(&p, (0u8..200).collect::<Vec<_>>()).unwrap();
        let r = serve_file(&p, Some("bytes=10-19"));
        assert_eq!(r.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(r.body(), &(10u8..20).collect::<Vec<_>>());
        assert_eq!(r.headers()[header::CONTENT_RANGE], "bytes 10-19/200");
        let whole = serve_file(&p, None);
        assert_eq!(whole.status(), StatusCode::OK);
        assert_eq!(whole.body().len(), 200);
        assert_eq!(
            serve_file(&p, Some("bytes=500-")).status(),
            StatusCode::OK,
            "bad range: whole file"
        );
        std::fs::remove_file(p).ok();
    }

    #[test]
    fn reopening_a_file_keeps_its_id() {
        let books = Books::default();
        let a = books.register(PathBuf::from("/b/a.epub"));
        let b = books.register(PathBuf::from("/b/b.epub"));
        assert_ne!(a, b);
        assert_eq!(books.register(PathBuf::from("/b/a.epub")), a);
        assert_eq!(books.paths.lock().unwrap().len(), 2);
    }

    #[test]
    fn covers_revalidate_by_etag() {
        let p = std::env::temp_dir().join(format!("chiba-cover-{}.jpg", crate::store::now()));
        std::fs::write(&p, b"jpg").unwrap();
        let first = serve_cover(&p, None);
        assert_eq!(first.status(), StatusCode::OK);
        assert_eq!(first.body(), b"jpg");
        let etag = first.headers()[header::ETAG].to_str().unwrap().to_owned();
        let again = serve_cover(&p, Some(&etag));
        assert_eq!(again.status(), StatusCode::NOT_MODIFIED);
        assert!(again.body().is_empty());
        assert_eq!(serve_cover(&p, Some("\"other\"")).status(), StatusCode::OK);
        std::fs::remove_file(&p).ok();
        assert_eq!(serve_cover(&p, None).status(), StatusCode::NOT_FOUND);
    }

    #[test]
    fn percent_decode_handles_trailing_percent() {
        assert_eq!(percent_decode("a%20b"), "a b");
        assert_eq!(percent_decode("100%"), "100%");
        assert_eq!(percent_decode("x%2"), "x%2");
    }

    #[test]
    fn pending_open_waits_for_in_flight_import() {
        let pending = PendingOpen::default();
        let guard = pending.begin_import();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(25));
            guard.finish(Some("/books/opened.epub".into()));
        });
        let got = tauri::async_runtime::block_on(pending.take_or_wait());
        assert_eq!(got.as_deref(), Some("/books/opened.epub"));
        assert_eq!(tauri::async_runtime::block_on(pending.take_or_wait()), None);

        let dropped_guard = pending.begin_import();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(25));
            drop(dropped_guard);
        });
        assert_eq!(tauri::async_runtime::block_on(pending.take_or_wait()), None);
    }
}
