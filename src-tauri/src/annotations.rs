//! Annotations (#42): highlights, notes and bookmarks, stored in SQLite with UUID ids and
//! update times (sync-ready, M8). Export (#46) and quote cards (#47) write files the user picked.

use rusqlite::params;
use serde::{Deserialize, Serialize};
use tauri::{Manager, State};

use crate::store::{Store, now};

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Annotation {
    pub id: String,
    pub key: String,
    /// "highlight" or "bookmark".
    pub kind: String,
    pub cfi: String,
    /// Highlight colour slot 0-3, resolved through the current page palette.
    #[serde(default)]
    pub color: i64,
    pub note: Option<String>,
    /// The highlighted text (or a bookmark's first words), for lists and export.
    pub text: Option<String>,
    pub chapter: Option<String>,
    /// Position in the book, for ordering.
    pub fraction: Option<f64>,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub updated_at: i64,
}

fn valid(a: &Annotation) -> Result<(), String> {
    if a.id.is_empty() || a.id.len() > 64 || a.key.is_empty() || !a.cfi.starts_with("epubcfi(") {
        return Err("invalid annotation".into());
    }
    if a.kind != "highlight" && a.kind != "bookmark" {
        return Err("unknown annotation kind".into());
    }
    Ok(())
}

impl Store {
    pub fn annotations(&self, key: Option<&str>) -> rusqlite::Result<Vec<Annotation>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(
            "SELECT id, key, kind, cfi, color, note, text, chapter, fraction, created_at, updated_at
             FROM annotations WHERE ?1 IS NULL OR key = ?1
             ORDER BY key, COALESCE(fraction, 0), created_at",
        )?;
        stmt.query_map([key], |r| {
            Ok(Annotation {
                id: r.get(0)?,
                key: r.get(1)?,
                kind: r.get(2)?,
                cfi: r.get(3)?,
                color: r.get(4)?,
                note: r.get(5)?,
                text: r.get(6)?,
                chapter: r.get(7)?,
                fraction: r.get(8)?,
                created_at: r.get(9)?,
                updated_at: r.get(10)?,
            })
        })?
        .collect()
    }

    /// Insert or update (by id). Returns the stored annotation with its timestamps.
    pub fn save_annotation(&self, a: &Annotation) -> rusqlite::Result<Annotation> {
        let t = now();
        self.conn().execute(
            "INSERT INTO annotations (id, key, kind, cfi, color, note, text, chapter, fraction, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10)
             ON CONFLICT(id) DO UPDATE SET color = excluded.color, note = excluded.note,
               text = COALESCE(excluded.text, annotations.text), updated_at = excluded.updated_at",
            params![
                a.id,
                a.key,
                a.kind,
                a.cfi,
                a.color.clamp(0, 3),
                a.note.as_deref().map(str::trim).filter(|n| !n.is_empty()),
                a.text,
                a.chapter,
                a.fraction,
                t
            ],
        )?;
        let id = a.id.clone();
        Ok(self
            .annotations(Some(&a.key))?
            .into_iter()
            .find(|x| x.id == id)
            .expect("just saved"))
    }

    pub fn delete_annotation(&self, id: &str) -> rusqlite::Result<()> {
        self.conn()
            .execute("DELETE FROM annotations WHERE id = ?1", [id])?;
        Ok(())
    }
}

fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

/// Off the main thread (`async`), so a busy store lock can't freeze the window.
#[tauri::command(async)]
pub fn annotations_list(
    key: Option<String>,
    store: State<'_, Store>,
) -> Result<Vec<Annotation>, String> {
    store.annotations(key.as_deref()).map_err(err)
}

#[tauri::command]
pub fn annotation_save(
    annotation: Annotation,
    store: State<'_, Store>,
) -> Result<Annotation, String> {
    valid(&annotation)?;
    store.save_annotation(&annotation).map_err(err)
}

#[tauri::command]
pub fn annotation_delete(id: String, store: State<'_, Store>) -> Result<(), String> {
    store.delete_annotation(&id).map_err(err)
}

/// Extract raw bytes from an IPC request body. Desktop/iOS send `InvokeBody::Raw`, while Android
/// falls back to `postMessage` where typed arrays arrive as `InvokeBody::Json(Array)`.
pub(crate) fn request_bytes(body: &tauri::ipc::InvokeBody) -> Result<Vec<u8>, String> {
    match body {
        tauri::ipc::InvokeBody::Raw(bytes) => Ok(bytes.clone()),
        tauri::ipc::InvokeBody::Json(serde_json::Value::Array(items)) => {
            let mut out = Vec::with_capacity(items.len());
            for item in items {
                let b = item
                    .as_u64()
                    .and_then(|n| u8::try_from(n).ok())
                    .ok_or_else(|| "The export could not be read.".to_string())?;
                out.push(b);
            }
            Ok(out)
        }
        _ => Err("The export could not be read.".into()),
    }
}

/// Write an export or a quote card to a path the user chose in a save dialog. Only the file
/// types ChibaReader exports are allowed. The contents arrive as the raw request body (a PNG as
/// JSON would be an array of numbers) and the path, percent-encoded, in the `path` header.
#[tauri::command]
pub async fn write_export(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let contents = request_bytes(request.body())?;
    let path = request
        .headers()
        .get("path")
        .and_then(|v| v.to_str().ok())
        .map(crate::books::percent_decode)
        .ok_or("The export has nowhere to go.")?;
    tauri::async_runtime::spawn_blocking(move || export_to(&path, &contents))
        .await
        .map_err(err)?
}

fn export_to(path: &str, contents: &[u8]) -> Result<(), String> {
    let p = std::path::Path::new(path);
    let ok = p.extension().is_some_and(|e| {
        ["md", "csv", "png", "txt"]
            .iter()
            .any(|x| e.eq_ignore_ascii_case(x))
    });
    if !ok {
        return Err("Exports are saved as .md, .csv, .txt or .png files.".into());
    }
    std::fs::write(p, contents).map_err(err)
}

fn export_mime_type(ext: &str) -> Result<(&'static str, &'static str), String> {
    match ext.to_ascii_lowercase().as_str() {
        "md" => Ok(("md", "text/markdown")),
        "csv" => Ok(("csv", "text/csv")),
        "png" => Ok(("png", "image/png")),
        "txt" => Ok(("txt", "text/plain")),
        _ => Err("Exports are saved as .md, .csv, .txt or .png files.".into()),
    }
}

fn sanitize_export_name(raw_name: Option<&str>, ext: &str) -> String {
    let base = raw_name
        .map(|s| s.replace('\0', ""))
        .and_then(|s| {
            let tail = s.rsplit(['/', '\\']).next().unwrap_or("");
            std::path::Path::new(tail)
                .file_name()
                .and_then(|n| n.to_str())
                .map(str::to_owned)
        })
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty() && s != "." && s != "..")
        .unwrap_or_else(|| format!("export.{ext}"));
    if std::path::Path::new(&base)
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case(ext))
    {
        base
    } else {
        format!("{base}.{ext}")
    }
}

/// Write an export or quote card to `<cache_dir>/exports/<name>` and launch Android's share sheet.
#[tauri::command]
pub async fn share_export(
    app: tauri::AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<bool, String> {
    let contents = request_bytes(request.body())?;
    let raw_ext = request
        .headers()
        .get("ext")
        .and_then(|v| v.to_str().ok())
        .ok_or("Exports are saved as .md, .csv, .txt or .png files.")?;
    let (ext, mime_type) = export_mime_type(raw_ext)?;
    let raw_name = request
        .headers()
        .get("name")
        .and_then(|v| v.to_str().ok())
        .map(crate::books::percent_decode);
    let file_name = sanitize_export_name(raw_name.as_deref(), ext);

    tauri::async_runtime::spawn_blocking(move || {
        let exports_dir = app.path().cache_dir().map_err(err)?.join("exports");
        std::fs::create_dir_all(&exports_dir).map_err(err)?;
        let dest = exports_dir.join(&file_name);
        std::fs::write(&dest, &contents).map_err(err)?;
        #[cfg(target_os = "android")]
        {
            crate::android_bridge::share_file(&dest, mime_type, Some(&file_name))
        }
        #[cfg(not(target_os = "android"))]
        {
            let _ = (&dest, mime_type);
            let _ = std::fs::remove_file(&dest);
            Err("Share export is only supported on Android.".into())
        }
    })
    .await
    .map_err(err)?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ann(id: &str, key: &str, kind: &str, fraction: f64) -> Annotation {
        Annotation {
            id: id.into(),
            key: key.into(),
            kind: kind.into(),
            cfi: "epubcfi(/6/4!/4/2,/1:0,/1:10)".into(),
            color: 1,
            note: None,
            text: Some("Call me Ishmael".into()),
            chapter: Some("Loomings".into()),
            fraction: Some(fraction),
            created_at: 0,
            updated_at: 0,
        }
    }

    #[test]
    fn annotations_round_trip_and_update_in_place() {
        let store = Store::in_memory();
        let saved = store
            .save_annotation(&ann("a1", "k1", "highlight", 0.5))
            .unwrap();
        assert!(saved.created_at > 0 && saved.updated_at == saved.created_at);
        store
            .save_annotation(&ann("a0", "k1", "bookmark", 0.1))
            .unwrap();
        store
            .save_annotation(&ann("b1", "k2", "highlight", 0.2))
            .unwrap();

        let mut edit = saved.clone();
        edit.note = Some("  the narrator  ".into());
        edit.color = 9;
        edit.text = None;
        let edited = store.save_annotation(&edit).unwrap();
        assert_eq!(edited.note.as_deref(), Some("the narrator"));
        assert_eq!(edited.color, 3, "colour slot clamped");
        assert_eq!(edited.text.as_deref(), Some("Call me Ishmael"), "text kept");

        let k1 = store.annotations(Some("k1")).unwrap();
        assert_eq!(
            k1.iter().map(|a| a.id.as_str()).collect::<Vec<_>>(),
            ["a0", "a1"],
            "book order"
        );
        assert_eq!(store.annotations(None).unwrap().len(), 3);
        store.delete_annotation("a1").unwrap();
        assert_eq!(store.annotations(Some("k1")).unwrap().len(), 1);
    }

    #[test]
    fn invalid_annotations_and_export_types_are_refused() {
        let mut a = ann("x", "k", "highlight", 0.0);
        a.cfi = "not a cfi".into();
        assert!(valid(&a).is_err());
        let mut b = ann("x", "k", "scribble", 0.0);
        b.cfi = "epubcfi(/6/2!/4)".into();
        assert!(valid(&b).is_err());
        assert!(export_to("C:/x/evil.exe", &[]).is_err());
    }

    #[test]
    fn sanitizes_export_names_and_extracts_body_bytes() {
        assert_eq!(
            sanitize_export_name(Some("../../etc/My Notes.md"), "md"),
            "My Notes.md"
        );
        assert_eq!(sanitize_export_name(Some("..\\quote"), "png"), "quote.png");
        assert_eq!(sanitize_export_name(Some(".."), "csv"), "export.csv");
        assert_eq!(sanitize_export_name(None, "txt"), "export.txt");
        assert_eq!(export_mime_type("MD").unwrap(), ("md", "text/markdown"));
        assert!(export_mime_type("exe").is_err());

        assert_eq!(
            request_bytes(&tauri::ipc::InvokeBody::Raw(vec![1, 2, 3])).unwrap(),
            vec![1, 2, 3]
        );
        assert_eq!(
            request_bytes(&tauri::ipc::InvokeBody::Json(serde_json::json!([10, 255]))).unwrap(),
            vec![10, 255]
        );
        assert!(request_bytes(&tauri::ipc::InvokeBody::Json(serde_json::json!([256]))).is_err());
    }
}
