//! Open Library lookup (#39), opt-in: nothing is sent unless the user clicks "Look up" in the
//! edit dialog, and then only the title and author they see. Requests run here rather than in
//! the webview so the content security policy stays closed to the network: result covers come
//! back as small data: URLs, and a chosen cover is downloaded and thumbnailed in Rust.

use std::io::Read;
use std::time::Duration;

use base64::Engine;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};

use crate::store::Store;

const SEARCH: &str = "https://openlibrary.org/search.json";
const COVERS: &str = "https://covers.openlibrary.org/b/id";
const MAX_IMAGE: u64 = 8 * 1024 * 1024;

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LookupResult {
    pub title: String,
    pub author: Option<String>,
    pub year: Option<i64>,
    pub series: Option<String>,
    pub cover_id: Option<i64>,
    /// Small cover preview as a data: URL.
    pub preview: Option<String>,
}

#[derive(Deserialize)]
struct SearchResponse {
    #[serde(default)]
    docs: Vec<Doc>,
}

#[derive(Deserialize)]
struct Doc {
    title: Option<String>,
    #[serde(default)]
    author_name: Vec<String>,
    first_publish_year: Option<i64>,
    cover_i: Option<i64>,
    #[serde(default)]
    series: Vec<String>,
}

fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(12)))
        .user_agent("ChibaReader (https://github.com/Almclean/ChibaReader)")
        .build()
        .into()
}

fn get_bytes(agent: &ureq::Agent, url: &str) -> Result<Vec<u8>, String> {
    let mut res = agent.get(url).call().map_err(|e| e.to_string())?;
    let mut buf = Vec::new();
    res.body_mut()
        .as_reader()
        .take(MAX_IMAGE)
        .read_to_end(&mut buf)
        .map_err(|e| e.to_string())?;
    Ok(buf)
}

pub fn parse_results(json: &str) -> Vec<LookupResult> {
    serde_json::from_str::<SearchResponse>(json)
        .map(|r| r.docs)
        .unwrap_or_default()
        .into_iter()
        .filter_map(|d| {
            Some(LookupResult {
                title: d.title?,
                author: (!d.author_name.is_empty()).then(|| d.author_name.join(" & ")),
                year: d.first_publish_year,
                series: d.series.into_iter().next(),
                cover_id: d.cover_i,
                preview: None,
            })
        })
        .take(6)
        .collect()
}

#[tauri::command]
pub async fn openlibrary_search(
    title: String,
    author: Option<String>,
) -> Result<Vec<LookupResult>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let agent = agent();
        let mut req = agent
            .get(SEARCH)
            .query("title", title.trim())
            .query(
                "fields",
                "title,author_name,first_publish_year,cover_i,series",
            )
            .query("limit", "6");
        if let Some(a) = author.as_deref().map(str::trim).filter(|a| !a.is_empty()) {
            req = req.query("author", a);
        }
        let json = req
            .call()
            .map_err(|e| format!("Open Library couldn't be reached ({e})."))?
            .body_mut()
            .read_to_string()
            .map_err(|e| e.to_string())?;
        let mut results = parse_results(&json);
        for r in &mut results {
            if let Some(id) = r.cover_id
                && let Ok(bytes) = get_bytes(&agent, &format!("{COVERS}/{id}-S.jpg"))
            {
                r.preview = Some(format!(
                    "data:image/jpeg;base64,{}",
                    base64::engine::general_purpose::STANDARD.encode(bytes)
                ));
            }
        }
        Ok(results)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Download an Open Library cover and make it the book's custom cover.
#[tauri::command]
pub async fn openlibrary_use_cover<R: tauri::Runtime>(
    app: AppHandle<R>,
    key: String,
    cover_id: i64,
) -> Result<(), String> {
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        get_bytes(&agent(), &format!("{COVERS}/{cover_id}-L.jpg"))
    })
    .await
    .map_err(|e| e.to_string())??;
    use tauri::Manager;
    let store: State<'_, Store> = app.state();
    crate::edits::book_set_cover(app.clone(), key, bytes, store)
}

#[cfg(test)]
mod tests {
    use super::parse_results;

    /// Network: run by hand. `cargo test --manifest-path src-tauri/Cargo.toml live_search -- --ignored`
    #[test]
    #[ignore]
    fn live_search() {
        let results = tauri::async_runtime::block_on(super::openlibrary_search(
            "Moby-Dick".into(),
            Some("Herman Melville".into()),
        ))
        .unwrap();
        assert!(!results.is_empty());
        assert!(results[0].title.to_lowercase().contains("moby"));
        assert!(
            results.iter().any(|r| r
                .preview
                .as_deref()
                .is_some_and(|p| p.starts_with("data:image/jpeg;base64,"))),
            "at least one cover preview"
        );
        println!(
            "{} results, first: {} ({:?})",
            results.len(),
            results[0].title,
            results[0].year
        );
    }

    #[test]
    fn parses_search_results() {
        let json = r#"{"numFound":2,"docs":[
          {"title":"A Wizard of Earthsea","author_name":["Ursula K. Le Guin"],"first_publish_year":1968,"cover_i":123,"series":["Earthsea Cycle"]},
          {"author_name":["No Title"]},
          {"title":"Earthsea","author_name":[]}
        ]}"#;
        let r = parse_results(json);
        assert_eq!(r.len(), 2, "docs without a title are skipped");
        assert_eq!(r[0].author.as_deref(), Some("Ursula K. Le Guin"));
        assert_eq!(r[0].series.as_deref(), Some("Earthsea Cycle"));
        assert_eq!(r[0].cover_id, Some(123));
        assert_eq!(r[1].author, None);
        assert!(parse_results("not json").is_empty());
    }
}
