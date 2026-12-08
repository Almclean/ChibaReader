//! Offline English dictionary (#45): WordNet 3.1 definitions, bundled with the app
//! (resources/dictionary-en.tsv.gz, built by scripts/build-dictionary.mjs). Nothing leaves the
//! machine, so unlike the online lookup it needs no permission. Loaded on first use.

use std::io::{BufRead, BufReader, Read};
use std::path::Path;
use std::sync::OnceLock;

use tauri::Manager;

use crate::lookup::Sense;

/// One `word\tpos\tdef1\x1fdef2…` line of the dictionary, found by its lowercased word.
struct Entry {
    /// The lowercased word, as a range of `Dict::keys`.
    key_start: u32,
    key_len: u32,
    /// Where the line starts in `Dict::text`.
    line: u32,
}

/// The dictionary kept as its own text plus a sorted index of line offsets. Parsing every
/// line into strings made ~155k maps and over a million small allocations held all session;
/// this keeps the text in one buffer and builds `Sense`s only for the word looked up.
pub struct Dict {
    text: String,
    /// Every lowercased word, back to back.
    keys: String,
    /// Sorted by key; lines of one word stay in file order.
    entries: Vec<Entry>,
}

impl Dict {
    #[cfg(test)]
    pub fn parse(text: &str) -> Self {
        Self::from_text(text.to_owned())
    }

    fn from_text(text: String) -> Self {
        let mut keys = String::new();
        let mut entries = Vec::new();
        let mut start = 0;
        for line in text.split_inclusive('\n') {
            let mut parts = line.splitn(3, '\t');
            if let (Some(word), Some(_), Some(_)) = (parts.next(), parts.next(), parts.next()) {
                let key_start = keys.len() as u32;
                keys.extend(word.chars().flat_map(char::to_lowercase));
                entries.push(Entry {
                    key_start,
                    key_len: keys.len() as u32 - key_start,
                    line: start as u32,
                });
            }
            start += line.len();
        }
        // A stable sort, so a word's senses keep their order.
        entries.sort_by(|a, b| key(&keys, a).cmp(key(&keys, b)));
        entries.shrink_to_fit();
        keys.shrink_to_fit();
        Self {
            text,
            keys,
            entries,
        }
    }

    pub fn load(path: &Path) -> std::io::Result<Self> {
        // Decompressed straight from the file: the compressed bytes are never held in memory.
        // Android's AAPT2 strips `.gz` and decompresses bundled assets transparently, so sniff
        // the gzip magic header instead of assuming compression from the filename.
        let mut file = BufReader::new(std::fs::File::open(path)?);
        let mut text = String::new();
        if file.fill_buf()?.starts_with(&[0x1f, 0x8b]) {
            flate2::read::GzDecoder::new(file).read_to_string(&mut text)?;
        } else {
            file.read_to_string(&mut text)?;
        }
        text.shrink_to_fit();
        Ok(Self::from_text(text))
    }

    /// The senses listed for an exact (lowercased) word, in file order.
    fn senses<'a>(&'a self, word: &'a str) -> impl Iterator<Item = Sense> + 'a {
        let first = self.entries.partition_point(|e| key(&self.keys, e) < word);
        self.entries[first..]
            .iter()
            .take_while(move |e| key(&self.keys, e) == word)
            .filter_map(|e| {
                let line = &self.text[e.line as usize..];
                let line = line.split('\n').next().unwrap_or(line);
                let line = line.strip_suffix('\r').unwrap_or(line);
                let mut parts = line.splitn(3, '\t').skip(1);
                let (pos, defs) = (parts.next()?, parts.next()?);
                Some(Sense {
                    part_of_speech: pos.to_string(),
                    definitions: defs.split('\x1f').map(str::to_string).collect(),
                })
            })
    }

    /// Definitions for a word as it appears in the text: the word itself, else its base form.
    pub fn define(&self, word: &str) -> Vec<Sense> {
        let word = normalise(word);
        if word.is_empty() {
            return vec![];
        }
        for (candidate, pos) in candidates(&word) {
            let found: Vec<Sense> = self
                .senses(&candidate)
                .filter(|s| pos.is_none_or(|p| p == s.part_of_speech))
                .collect();
            if !found.is_empty() {
                return found;
            }
        }
        vec![]
    }

    /// How many different words there are.
    #[cfg(test)]
    fn words(&self) -> usize {
        self.entries
            .windows(2)
            .filter(|w| key(&self.keys, &w[0]) != key(&self.keys, &w[1]))
            .count()
            + usize::from(!self.entries.is_empty())
    }
}

fn key<'a>(keys: &'a str, e: &Entry) -> &'a str {
    &keys[e.key_start as usize..(e.key_start + e.key_len) as usize]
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
            #[cfg(target_os = "android")]
            {
                let cached = app
                    .path()
                    .cache_dir()
                    .ok()?
                    .join(format!("dictionary-en-{}.tsv", env!("CARGO_PKG_VERSION")));
                if !cached.is_file() {
                    let ok = crate::android_bridge::extract_asset(
                        "resources/dictionary-en.tsv.gz",
                        &cached,
                    )
                    .unwrap_or(false);
                    if !ok {
                        return None;
                    }
                }
                Dict::load(&cached).ok()
            }
            #[cfg(not(target_os = "android"))]
            {
                let path = [
                    "resources/dictionary-en.tsv.gz",
                    "assets/resources/dictionary-en.tsv.gz",
                ]
                .into_iter()
                .find_map(|rel| {
                    app.path()
                        .resolve(rel, tauri::path::BaseDirectory::Resource)
                        .ok()
                        .filter(|p| p.is_file())
                })?;
                Dict::load(&path).ok()
            }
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
        assert!(d.words() > 100_000);
        assert_eq!(
            d.define("lanterns")[0].definitions[0],
            "light in a transparent protective case"
        );
        assert!(!d.define("archived").is_empty());
        println!("dictionary: {} words in {ms} ms", d.words());
    }

    #[test]
    fn the_compact_index_keeps_file_order_case_and_line_endings() {
        let d = Dict::parse(
            "zebra\tnoun\tstriped horse\r\n\
             Paris\tnoun\tcapital of France\r\n\
             malformed line\r\n\
             bank\tnoun\tsloping land\x1fa financial institution\r\n\
             apple\tnoun\tfruit\r\n\
             bank\tverb\ttip laterally\r\n\
             paris\tnoun\ta Trojan prince",
        );
        assert_eq!(d.words(), 4);
        let bank = d.define("BANK");
        assert_eq!(
            bank.iter()
                .map(|s| s.part_of_speech.as_str())
                .collect::<Vec<_>>(),
            ["noun", "verb"],
            "senses in file order"
        );
        assert_eq!(
            bank[0].definitions,
            ["sloping land", "a financial institution"]
        );
        assert_eq!(bank[1].definitions, ["tip laterally"], "no stray \\r");
        let paris = d.define("paris");
        assert_eq!(paris.len(), 2, "capitalised headwords are found lowercased");
        assert_eq!(paris[0].definitions, ["capital of France"]);
        assert_eq!(d.define("zebras")[0].definitions, ["striped horse"]);
        assert!(d.define("malformed").is_empty());
        assert!(d.define("ban").is_empty(), "prefixes are not matches");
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

    #[test]
    fn loads_both_gzip_and_plain_tsv_dictionaries() {
        use flate2::Compression;
        use flate2::write::GzEncoder;
        use std::io::Write;

        let sample = "lantern\tnoun\tlight in a transparent protective case\n";
        let stamp = format!(
            "chibareader-dict-test-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        );
        let dir = std::env::temp_dir().join(stamp);
        std::fs::create_dir_all(&dir).unwrap();
        struct Cleanup(std::path::PathBuf);
        impl Drop for Cleanup {
            fn drop(&mut self) {
                let _ = std::fs::remove_dir_all(&self.0);
            }
        }
        let _guard = Cleanup(dir.clone());

        let plain_path = dir.join("dictionary-en.tsv");
        std::fs::write(&plain_path, sample).unwrap();
        let plain = Dict::load(&plain_path).unwrap();
        assert_eq!(
            plain.define("lantern")[0].definitions[0],
            "light in a transparent protective case"
        );

        let gz_path = dir.join("dictionary-en.tsv.gz");
        let mut enc = GzEncoder::new(
            std::fs::File::create(&gz_path).unwrap(),
            Compression::default(),
        );
        enc.write_all(sample.as_bytes()).unwrap();
        enc.finish().unwrap();
        let gzipped = Dict::load(&gz_path).unwrap();
        assert_eq!(
            gzipped.define("lantern")[0].definitions[0],
            "light in a transparent protective case"
        );
    }
}
