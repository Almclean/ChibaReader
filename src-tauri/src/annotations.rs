//! Annotations (#42): highlights, notes and bookmarks, stored in SQLite with UUID ids and
//! update times (sync-ready, M8). Export (#46) and quote cards (#47) write files the user picked.

use rusqlite::params;
use serde::{Deserialize, Serialize};
use tauri::State;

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

/// Write an export or a quote card to a path the user chose in a save dialog. Only the file
/// types ChibaReader exports are allowed. The contents arrive as the raw request body (a PNG as
/// JSON would be an array of numbers) and the path, percent-encoded, in the `path` header.
#[tauri::command]
pub async fn write_export(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(contents) = request.body() else {
        return Err("The export could not be read.".into());
    };
    let path = request
        .headers()
        .get("path")
        .and_then(|v| v.to_str().ok())
        .map(crate::books::percent_decode)
        .ok_or("The export has nowhere to go.")?;
    let contents = contents.clone();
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
}
