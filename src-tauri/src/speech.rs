//! Read aloud on Linux (#98). WebKitGTK usually has no Web Speech voices, so the app speaks
//! through speech-dispatcher's `spd-say` instead, behind the same engine interface as the Web
//! Speech engine (speak a sentence, resolve when it's spoken; stop). Elsewhere, and where
//! speech-dispatcher isn't installed, `tts_available` is false and the app uses Web Speech.

use std::io::Write;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NativeVoice {
    /// The synthesis voice name, as `spd-say -y` takes it.
    pub id: String,
    pub name: String,
    pub lang: String,
}

/// The `spd-say` on PATH (Linux only).
fn spd_say() -> Option<PathBuf> {
    if !cfg!(target_os = "linux") {
        return None;
    }
    std::env::var_os("PATH").and_then(|paths| {
        std::env::split_paths(&paths)
            .map(|dir| dir.join("spd-say"))
            .find(|p| p.is_file())
    })
}

/// Arguments for one utterance, read from stdin (`-e`) so text can't be mistaken for options;
/// `-w` waits until it has been spoken. Web Speech rates (0.5–2, 1 normal) map to -100..100.
pub fn speak_args(lang: Option<&str>, rate: f64, voice: Option<&str>) -> Vec<String> {
    let mut args = vec!["-w".to_string(), "-e".to_string()];
    let rate = ((rate - 1.0) * 100.0).round().clamp(-100.0, 100.0) as i64;
    args.extend(["-r".to_string(), rate.to_string()]);
    if let Some(lang) = lang.filter(|l| !l.is_empty()) {
        // speech-dispatcher takes the primary language subtag.
        let primary = lang.split(['-', '_']).next().unwrap_or(lang).to_lowercase();
        args.extend(["-l".to_string(), primary]);
    }
    if let Some(voice) = voice.filter(|v| !v.is_empty()) {
        args.extend(["-y".to_string(), voice.to_string()]);
    }
    args
}

/// Parse `spd-say -L`: a header line, then "NAME LANGUAGE VARIANT" columns.
pub fn parse_voices(output: &str) -> Vec<NativeVoice> {
    output
        .lines()
        .skip_while(|l| !l.trim_start().starts_with("NAME"))
        .skip(1)
        .filter_map(|line| {
            let cols: Vec<&str> = line.split_whitespace().collect();
            if cols.len() < 2 {
                return None;
            }
            // Names can contain spaces; the language is the second-to-last column when a
            // variant is present ("none" or a name), else the last.
            let (name, lang) = if cols.len() >= 3 {
                (cols[..cols.len() - 2].join(" "), cols[cols.len() - 2])
            } else {
                (cols[0].to_string(), cols[1])
            };
            Some(NativeVoice {
                id: name.clone(),
                name,
                lang: lang.to_string(),
            })
        })
        .collect()
}

#[derive(Default)]
pub struct Speaking(Arc<Mutex<Option<Child>>>);

#[tauri::command]
pub fn tts_available() -> bool {
    spd_say().is_some()
}

#[tauri::command]
pub async fn tts_voices() -> Vec<NativeVoice> {
    let Some(spd) = spd_say() else { return vec![] };
    tauri::async_runtime::spawn_blocking(move || {
        Command::new(spd)
            .arg("-L")
            .output()
            .map(|o| parse_voices(&String::from_utf8_lossy(&o.stdout)))
            .unwrap_or_default()
    })
    .await
    .unwrap_or_default()
}

/// Speak one sentence and resolve when it has been spoken, or stopped.
#[tauri::command]
pub async fn tts_speak(
    state: tauri::State<'_, Speaking>,
    text: String,
    lang: Option<String>,
    rate: f64,
    voice: Option<String>,
) -> Result<(), String> {
    let spd = spd_say().ok_or("speech-dispatcher (spd-say) isn't installed")?;
    let mut child = Command::new(spd)
        .args(speak_args(lang.as_deref(), rate, voice.as_deref()))
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(text.as_bytes())
            .map_err(|e| e.to_string())?;
    } // stdin closes here: spd-say reads to EOF, then speaks.
    let slot = state.0.clone();
    *slot.lock().unwrap() = Some(child);
    tauri::async_runtime::spawn_blocking(move || {
        loop {
            let mut guard = slot.lock().unwrap();
            match guard.as_mut() {
                // Stopped: tts_stop took the child.
                None => return,
                Some(child) => {
                    if !matches!(child.try_wait(), Ok(None)) {
                        *guard = None;
                        return;
                    }
                }
            }
            drop(guard);
            std::thread::sleep(Duration::from_millis(40));
        }
    })
    .await
    .map_err(|e| e.to_string())
}

/// Stop speaking now: end the waiting client and cancel what speech-dispatcher is saying.
#[tauri::command]
pub fn tts_stop(state: tauri::State<'_, Speaking>) {
    if let Some(mut child) = state.0.lock().unwrap().take() {
        let _ = child.kill();
        let _ = child.wait();
    }
    if let Some(spd) = spd_say() {
        let _ = Command::new(spd).arg("-C").status();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn speak_args_map_rate_language_and_voice() {
        assert_eq!(speak_args(None, 1.0, None), ["-w", "-e", "-r", "0"]);
        assert_eq!(
            speak_args(Some("en-GB"), 1.5, Some("English (Great Britain)")),
            [
                "-w",
                "-e",
                "-r",
                "50",
                "-l",
                "en",
                "-y",
                "English (Great Britain)"
            ]
        );
        assert_eq!(
            speak_args(Some("pt_BR"), 0.75, None),
            ["-w", "-e", "-r", "-25", "-l", "pt"]
        );
        assert_eq!(
            speak_args(Some(""), 3.0, Some("")),
            ["-w", "-e", "-r", "100"]
        );
    }

    #[test]
    fn parses_spd_say_voice_lists() {
        let out = "NAME                 LANGUAGE  VARIANT\n\
                   English (America)    en-US     none\n\
                   Spanish              es        none\n\
                   klatt                en        klatt\n";
        let voices = parse_voices(out);
        assert_eq!(voices.len(), 3);
        assert_eq!(
            voices[0],
            NativeVoice {
                id: "English (America)".into(),
                name: "English (America)".into(),
                lang: "en-US".into()
            }
        );
        assert_eq!(voices[2].lang, "en");
        assert!(parse_voices("").is_empty());
    }

    #[test]
    fn unavailable_off_linux() {
        if !cfg!(target_os = "linux") {
            assert!(!tts_available());
        }
    }
}
