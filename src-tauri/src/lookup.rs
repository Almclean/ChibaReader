//! Look up a selected word (#45), online and opt-in: the frontend only calls these after the
//! reader has turned lookup on, and only the selected word or phrase is sent. Definitions come
//! from Wiktionary, summaries from Wikipedia, in the book's language where available. Requests
//! run here so the webview's content security policy stays closed to the network.
//!
//! English definitions also work offline, from the bundled dictionary (dictionary.rs).

use std::time::Duration;

use serde::{Deserialize, Serialize};

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Sense {
    pub part_of_speech: String,
    pub definitions: Vec<String>,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub title: String,
    pub extract: String,
    pub url: String,
}

fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(10)))
        .user_agent("ChibaReader (https://github.com/Almclean/ChibaReader)")
        .http_status_as_error(false)
        .build()
        .into()
}

fn encode(s: &str) -> String {
    s.trim()
        .bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                (b as char).to_string()
            }
            b' ' => "_".into(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

/// Language code from a BCP 47 tag ("en-GB" -> "en"); anything unusual falls back to English.
fn lang(tag: Option<&str>) -> String {
    tag.and_then(|t| t.split(['-', '_']).next())
        .map(str::to_ascii_lowercase)
        .filter(|l| (2..=3).contains(&l.len()) && l.chars().all(|c| c.is_ascii_lowercase()))
        .unwrap_or_else(|| "en".into())
}

fn strip_html(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut in_tag = false;
    for c in s.chars() {
        match c {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(c),
            _ => {}
        }
    }
    out.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&nbsp;", " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

#[derive(Deserialize)]
struct WiktEntry {
    #[serde(rename = "partOfSpeech")]
    part_of_speech: String,
    #[serde(default)]
    definitions: Vec<WiktDef>,
}

#[derive(Deserialize)]
struct WiktDef {
    definition: String,
}

/// Parse Wiktionary's REST "definition" response for one language.
pub fn parse_definitions(json: &str, lang: &str) -> Vec<Sense> {
    let Ok(map) = serde_json::from_str::<std::collections::HashMap<String, Vec<WiktEntry>>>(json)
    else {
        return Vec::new();
    };
    map.get(lang)
        .or_else(|| map.get("en"))
        .map(|entries| {
            entries
                .iter()
                .map(|e| Sense {
                    part_of_speech: e.part_of_speech.clone(),
                    definitions: e
                        .definitions
                        .iter()
                        .map(|d| strip_html(&d.definition))
                        .filter(|d| !d.is_empty())
                        .take(4)
                        .collect(),
                })
                .filter(|s| !s.definitions.is_empty())
                .take(4)
                .collect()
        })
        .unwrap_or_default()
}

#[derive(Deserialize)]
struct WikiSummary {
    title: String,
    #[serde(default)]
    extract: String,
    #[serde(rename = "type", default)]
    kind: String,
    content_urls: Option<WikiUrls>,
}

#[derive(Deserialize)]
struct WikiUrls {
    desktop: WikiPage,
}

#[derive(Deserialize)]
struct WikiPage {
    page: String,
}

pub fn parse_summary(json: &str) -> Option<Summary> {
    let s: WikiSummary = serde_json::from_str(json).ok()?;
    // Disambiguation pages and missing pages aren't useful in a popover.
    if s.extract.trim().is_empty() || s.kind == "disambiguation" {
        return None;
    }
    Some(Summary {
        title: s.title,
        extract: s.extract,
        url: s.content_urls.map(|u| u.desktop.page).unwrap_or_default(),
    })
}

fn get(url: &str) -> Result<Option<String>, String> {
    let mut res = agent()
        .get(url)
        .call()
        .map_err(|e| format!("Lookup failed ({e})."))?;
    if res.status() == 404 {
        return Ok(None);
    }
    if !res.status().is_success() {
        return Err(format!("Lookup failed ({}).", res.status()));
    }
    res.body_mut()
        .read_to_string()
        .map(Some)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn lookup_define(word: String, language: Option<String>) -> Result<Vec<Sense>, String> {
    let l = lang(language.as_deref());
    tauri::async_runtime::spawn_blocking(move || {
        let url = format!(
            "https://en.wiktionary.org/api/rest_v1/page/definition/{}",
            encode(&word.to_lowercase())
        );
        Ok(get(&url)?
            .map(|j| parse_definitions(&j, &l))
            .unwrap_or_default())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn lookup_wikipedia(
    term: String,
    language: Option<String>,
) -> Result<Option<Summary>, String> {
    let l = lang(language.as_deref());
    tauri::async_runtime::spawn_blocking(move || {
        let url = format!(
            "https://{l}.wikipedia.org/api/rest_v1/page/summary/{}",
            encode(&term)
        );
        Ok(get(&url)?.and_then(|j| parse_summary(&j)))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_wiktionary_definitions_for_the_book_language() {
        let json = r#"{
          "en": [{"partOfSpeech":"Noun","language":"English","definitions":[
             {"definition":"A large <a href=\"/wiki/sea\">sea</a> mammal."},
             {"definition":""}]}],
          "fr": [{"partOfSpeech":"Nom","language":"French","definitions":[{"definition":"<b>baleine</b> &amp; co"}]}]
        }"#;
        let en = parse_definitions(json, "en");
        assert_eq!(
            en,
            vec![Sense {
                part_of_speech: "Noun".into(),
                definitions: vec!["A large sea mammal.".into()]
            }]
        );
        assert_eq!(
            parse_definitions(json, "fr")[0].definitions,
            ["baleine & co"]
        );
        assert_eq!(
            parse_definitions(json, "de")[0].part_of_speech,
            "Noun",
            "falls back to English"
        );
        assert!(parse_definitions("{oops", "en").is_empty());
    }

    #[test]
    fn parses_wikipedia_summaries_and_skips_disambiguation() {
        let ok = r#"{"title":"Moby-Dick","type":"standard","extract":"A novel by Herman Melville.",
                     "content_urls":{"desktop":{"page":"https://en.wikipedia.org/wiki/Moby-Dick"}}}"#;
        let s = parse_summary(ok).unwrap();
        assert_eq!(s.title, "Moby-Dick");
        assert!(s.url.ends_with("/Moby-Dick"));
        assert_eq!(
            parse_summary(
                r#"{"title":"Ahab","type":"disambiguation","extract":"Ahab may refer to"}"#
            ),
            None
        );
    }

    #[test]
    fn encodes_terms_and_languages_safely() {
        assert_eq!(encode("white whale"), "white_whale");
        assert_eq!(encode("café/../x"), "caf%C3%A9%2F..%2Fx");
        assert_eq!(lang(Some("en-GB")), "en");
        assert_eq!(lang(Some("../evil")), "en");
        assert_eq!(lang(None), "en");
    }

    /// Network: run by hand. `cargo test --manifest-path src-tauri/Cargo.toml live_lookup -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn live_lookup() {
        let senses =
            tauri::async_runtime::block_on(lookup_define("whale".into(), Some("en".into())))
                .unwrap();
        assert!(!senses.is_empty());
        let wiki =
            tauri::async_runtime::block_on(lookup_wikipedia("Moby-Dick".into(), Some("en".into())))
                .unwrap();
        assert!(wiki.is_some());
        println!(
            "{} senses; wikipedia: {}",
            senses.len(),
            wiki.unwrap().title
        );
    }
}
