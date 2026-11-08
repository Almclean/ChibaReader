//! Offline English dictionary (#45): WordNet 3.1 definitions, bundled with the app
//! (resources/dictionary-en.tsv.gz, built by scripts/build-dictionary.mjs). Nothing leaves the
//! machine, so unlike the online lookup it needs no permission. Loaded on first use.

use std::collections::HashMap;
use std::io::Read;
use std::path::Path;
use std::sync::OnceLock;

use tauri::Manager;

use crate::lookup::Sense;

/// The words, each with its (part of speech, definitions) entries.
pub struct Dict(HashMap<String, Vec<Sense>>);

impl Dict {
    pub fn parse(text: &str) -> Self {
        let mut map: HashMap<String, Vec<Sense>> = HashMap::new();
        for line in text.lines() {
            let mut parts = line.splitn(3, '\t');
            let (Some(word), Some(pos), Some(defs)) = (parts.next(), parts.next(), parts.next())
            else {
                continue;
            };
            map.entry(word.to_lowercase()).or_default().push(Sense {
                part_of_speech: pos.to_string(),
                definitions: defs.split('\x1f').map(str::to_string).collect(),
            });
        }
        Self(map)
    }

    pub fn load(path: &Path) -> std::io::Result<Self> {
        let bytes = std::fs::read(path)?;
        let mut text = String::new();
        flate2::read::GzDecoder::new(&bytes[..]).read_to_string(&mut text)?;
        Ok(Self::parse(&text))
    }

    /// Definitions for a word as it appears in the text: the word itself, else its base form.
    pub fn define(&self, word: &str) -> Vec<Sense> {
        let word = normalise(word);
        if word.is_empty() {
            return vec![];
        }
        for (candidate, pos) in candidates(&word) {
            if let Some(senses) = self.0.get(&candidate) {
                let found: Vec<Sense> = senses
                    .iter()
                    .filter(|s| pos.is_none_or(|p| p == s.part_of_speech))
                    .cloned()
                    .collect();
                if !found.is_empty() {
                    return found;
                }
            }
        }
        vec![]
    }
}

/// Lowercase, trim surrounding punctuation, curly apostrophes to straight.
fn normalise(word: &str) -> String {
    word.trim()
        .trim_matches(|c: char| !c.is_alphanumeric() && c != '\'' && c != '-' && c != ' ')
        .replace(['\u{2019}', '\u{2018}'], "'")
        .trim_matches('\'')
        .to_lowercase()
}

/// The word, then base forms by WordNet's detachment rules ("morphy"), with the part of speech
/// each rule implies. Irregular forms ("ran", "mice") aren't covered; online lookup still is.
fn candidates(word: &str) -> Vec<(String, Option<&'static str>)> {
    const RULES: &[(&str, &str, &str)] = &[
        ("s", "", "noun"),
        ("ses", "s", "noun"),
        ("xes", "x", "noun"),
        ("zes", "z", "noun"),
        ("ches", "ch", "noun"),
        ("shes", "sh", "noun"),
        ("men", "man", "noun"),
        ("ies", "y", "noun"),
        ("s", "", "verb"),
        ("ies", "y", "verb"),
        ("es", "e", "verb"),
        ("es", "", "verb"),
        ("ed", "e", "verb"),
        ("ed", "", "verb"),
        ("ing", "e", "verb"),
        ("ing", "", "verb"),
        ("er", "", "adjective"),
        ("est", "", "adjective"),
        ("er", "e", "adjective"),
        ("est", "e", "adjective"),
    ];
    let mut out = vec![(word.to_string(), None)];
    for (suffix, ending, pos) in RULES {
        if let Some(stem) = word.strip_suffix(suffix)
            && stem.len() >= 2
        {
            out.push((format!("{stem}{ending}"), Some(*pos)));
        }
    }
    // Doubled final consonants: "running" -> "run", "stopped" -> "stop".
    for suffix in ["ing", "ed"] {
        if let Some(stem) = word.strip_suffix(suffix) {
            let b = stem.as_bytes();
            if b.len() >= 3 && b[b.len() - 1] == b[b.len() - 2] {
                out.push((stem[..stem.len() - 1].to_string(), Some("verb")));
            }
        }
    }
    out
}

#[derive(Default)]
pub struct Dictionary(OnceLock<Option<Dict>>);

/// Look a word up in the bundled English dictionary. Empty when the word isn't there (or the
/// dictionary isn't bundled, as in some development builds).
#[tauri::command]
pub async fn dictionary_define(app: tauri::AppHandle, word: String) -> Vec<Sense> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Dictionary>();
        let dict = state.0.get_or_init(|| {
            let path = app
                .path()
                .resolve(
                    "resources/dictionary-en.tsv.gz",
                    tauri::path::BaseDirectory::Resource,
                )
                .ok()?;
            Dict::load(&path).ok()
        });
        dict.as_ref().map(|d| d.define(&word)).unwrap_or_default()
    })
    .await
    .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dict() -> Dict {
        Dict::parse(
            "lantern\tnoun\tlight in a transparent protective case\n\
             run\tnoun\ta score in baseball\n\
             run\tverb\tmove fast by using one's feet\x1fflee\n\
             stop\tverb\tcome to a halt\n\
             archive\tverb\tput into an archive\n\
             happy\tadjective\tenjoying well-being\n\
             mouse\tnoun\tsmall rodent",
        )
    }

    #[test]
    fn finds_words_as_written() {
        let d = dict();
        let run = d.define("Run");
        assert_eq!(run.len(), 2);
        assert_eq!(
            run[1].definitions,
            vec!["move fast by using one's feet", "flee"]
        );
        assert_eq!(d.define("“lantern,”")[0].part_of_speech, "noun");
    }

    #[test]
    fn finds_base_forms_with_the_rule_s_part_of_speech() {
        let d = dict();
        assert_eq!(d.define("lanterns")[0].part_of_speech, "noun");
        // "runs" is both; the noun rule comes first, as in WordNet.
        assert_eq!(d.define("runs")[0].part_of_speech, "noun");
        assert_eq!(d.define("running")[0].part_of_speech, "verb");
        assert_eq!(d.define("stopped")[0].definitions[0], "come to a halt");
        assert_eq!(d.define("archived")[0].part_of_speech, "verb");
        assert_eq!(d.define("archiving")[0].part_of_speech, "verb");
    }

    #[test]
    fn the_bundled_dictionary_loads_quickly() {
        // Built by `npm run dictionary`; skipped where it hasn't been.
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/dictionary-en.tsv.gz");
        if !path.exists() {
            return;
        }
        let t = std::time::Instant::now();
        let d = Dict::load(&path).unwrap();
        let ms = t.elapsed().as_millis();
        assert!(d.0.len() > 100_000);
        assert_eq!(
            d.define("lanterns")[0].definitions[0],
            "light in a transparent protective case"
        );
        assert!(!d.define("archived").is_empty());
        println!("dictionary: {} words in {ms} ms", d.0.len());
    }

    #[test]
    fn misses_are_empty() {
        let d = dict();
        assert!(
            d.define("mice").is_empty(),
            "irregular forms aren't covered"
        );
        assert!(d.define("zzz").is_empty());
        assert!(d.define("  ").is_empty());
    }
}
