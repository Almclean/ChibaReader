//! Read aloud (#52): on iOS and macOS via `AVSpeechSynthesizer` (`speech_apple.m`, with iOS
//! background audio + Lock Screen controls); on Linux (#98) via speech-dispatcher's `spd-say` where
//! WebKitGTK has no Web Speech voices. Elsewhere, `tts_available` is false and the app uses Web Speech.

use std::path::PathBuf;
#[cfg(not(any(target_os = "ios", target_os = "macos", target_os = "android")))]
use std::process::Command;

#[cfg(not(any(target_os = "ios", target_os = "macos", target_os = "android")))]
use crate::speech_process;

use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NativeVoice {
    /// The synthesis voice identifier (`AVSpeechSynthesisVoice.identifier` on iOS, `spd-say -y` name on Linux).
    pub id: String,
    pub name: String,
    pub lang: String,
    #[serde(default)]
    pub quality: u8,
    #[serde(default)]
    pub default: bool,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(
    not(any(target_os = "ios", target_os = "macos", target_os = "android")),
    allow(dead_code)
)]
pub struct NativeSpeechProgress {
    pub queue_id: u64,
    pub index: i32,
    pub paused: bool,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct NativeSpeechState {
    pub queue_id: u64,
    pub index: i32,
    pub paused: bool,
    pub active: bool,
}

/// Map Web Speech rates (0.5–2, 1 normal) onto AVSpeechUtterance's rate scale.
#[cfg_attr(not(any(target_os = "ios", target_os = "macos")), allow(dead_code))]
pub fn ios_speech_rate(rate: f64, min: f32, default: f32, max: f32) -> f32 {
    let min = min as f64;
    let default = default as f64;
    let max = max as f64;
    if rate <= 1.0 {
        (default * rate).clamp(min, default) as f32
    } else {
        (default + (rate - 1.0) * 0.20).clamp(default, max) as f32
    }
}

#[cfg(any(target_os = "ios", target_os = "macos"))]
mod apple {
    use std::ffi::{CStr, CString, c_char, c_void};
    use std::sync::OnceLock;

    use tauri::Emitter;
    #[cfg(target_os = "ios")]
    use tauri::Manager;

    use super::{NativeSpeechProgress, NativeSpeechState, NativeVoice, ios_speech_rate};

    unsafe extern "C" {
        fn chiba_apple_tts_voices_json() -> *mut c_char;
        fn chiba_apple_tts_free_str(s: *mut c_char);
        fn chiba_apple_tts_set_remote_callback(cb: unsafe extern "C" fn(*const c_char));
        fn chiba_apple_tts_set_progress_callback(cb: unsafe extern "C" fn(u64, i32, bool));
        fn chiba_apple_tts_rate_bounds(out_min: *mut f32, out_default: *mut f32, out_max: *mut f32);
        fn chiba_apple_tts_speak(
            text: *const c_char,
            lang: *const c_char,
            voice_id: *const c_char,
            av_rate: f32,
            done_cb: unsafe extern "C" fn(*mut c_void),
            ctx: *mut c_void,
        );
        fn chiba_apple_tts_speak_queue(
            queue_id: u64,
            items_json: *const c_char,
            lang: *const c_char,
            voice_id: *const c_char,
            av_rate: f32,
            display_rate: f64,
            done_cb: unsafe extern "C" fn(*mut c_void),
            ctx: *mut c_void,
        );
        fn chiba_apple_tts_pause();
        fn chiba_apple_tts_resume();
        fn chiba_apple_tts_seek(delta: i32);
        fn chiba_apple_tts_set_prefs(
            lang: *const c_char,
            voice_id: *const c_char,
            av_rate: f32,
            display_rate: f64,
        );
        fn chiba_apple_tts_state(
            out_queue_id: *mut u64,
            out_index: *mut i32,
            out_paused: *mut bool,
            out_active: *mut bool,
        );
        fn chiba_apple_tts_stop();
        #[cfg(target_os = "ios")]
        fn chiba_apple_tts_now_playing(
            title: *const c_char,
            author: *const c_char,
            cover_path: *const c_char,
            playing: bool,
            rate: f64,
        );
    }

    type RemoteCallback = Box<dyn Fn(&str) + Send + Sync>;
    type ProgressCallback = Box<dyn Fn(NativeSpeechProgress) + Send + Sync>;

    static REMOTE: OnceLock<RemoteCallback> = OnceLock::new();
    static PROGRESS: OnceLock<ProgressCallback> = OnceLock::new();

    unsafe extern "C" fn on_remote(action: *const c_char) {
        if action.is_null() {
            return;
        }
        if let Ok(s) = unsafe { CStr::from_ptr(action) }.to_str()
            && let Some(cb) = REMOTE.get()
        {
            cb(s);
        }
    }

    unsafe extern "C" fn on_progress(queue_id: u64, index: i32, paused: bool) {
        if let Some(cb) = PROGRESS.get() {
            cb(NativeSpeechProgress {
                queue_id,
                index,
                paused,
            });
        }
    }

    unsafe extern "C" fn on_done(ctx: *mut c_void) {
        if !ctx.is_null() {
            let tx = unsafe { Box::from_raw(ctx.cast::<std::sync::mpsc::SyncSender<()>>()) };
            let _ = tx.try_send(());
        }
    }

    pub fn install_remote_events<R: tauri::Runtime>(app: tauri::AppHandle<R>) {
        let remote_app = app.clone();
        let _ = REMOTE.set(Box::new(move |action| {
            let _ = remote_app.emit("tts-remote", action);
        }));
        let _ = PROGRESS.set(Box::new(move |progress| {
            let _ = app.emit("tts-progress", progress);
        }));
        unsafe {
            chiba_apple_tts_set_remote_callback(on_remote);
            chiba_apple_tts_set_progress_callback(on_progress);
        }
    }

    pub fn voices() -> Vec<NativeVoice> {
        let ptr = unsafe { chiba_apple_tts_voices_json() };
        if ptr.is_null() {
            return vec![];
        }
        let parsed = unsafe { CStr::from_ptr(ptr) }
            .to_str()
            .ok()
            .and_then(|s| serde_json::from_str::<Vec<NativeVoice>>(s).ok())
            .unwrap_or_default();
        unsafe { chiba_apple_tts_free_str(ptr) };
        parsed
    }

    fn clean_cstr(s: &str) -> CString {
        CString::new(s.replace('\0', " ")).unwrap_or_default()
    }

    pub fn speak(
        text: &str,
        lang: Option<&str>,
        rate: f64,
        voice: Option<&str>,
    ) -> Result<(), String> {
        let mut min = 0.0f32;
        let mut default = 0.5f32;
        let mut max = 1.0f32;
        unsafe { chiba_apple_tts_rate_bounds(&mut min, &mut default, &mut max) };
        let av_rate = ios_speech_rate(rate, min, default, max);

        let c_text = clean_cstr(text);
        let c_lang = lang.filter(|l| !l.is_empty()).map(clean_cstr);
        let c_voice = voice.filter(|v| !v.is_empty()).map(clean_cstr);
        let (tx, rx) = std::sync::mpsc::sync_channel::<()>(1);
        let ctx = Box::into_raw(Box::new(tx)).cast::<c_void>();
        unsafe {
            chiba_apple_tts_speak(
                c_text.as_ptr(),
                c_lang.as_ref().map_or(std::ptr::null(), |s| s.as_ptr()),
                c_voice.as_ref().map_or(std::ptr::null(), |s| s.as_ptr()),
                av_rate,
                on_done,
                ctx,
            );
        }
        let _ = rx.recv();
        Ok(())
    }

    pub fn speak_queue(
        queue_id: u64,
        items: &[String],
        lang: Option<&str>,
        rate: f64,
        voice: Option<&str>,
    ) -> Result<(), String> {
        let mut min = 0.0f32;
        let mut default = 0.5f32;
        let mut max = 1.0f32;
        unsafe { chiba_apple_tts_rate_bounds(&mut min, &mut default, &mut max) };
        let av_rate = ios_speech_rate(rate, min, default, max);

        let items_json = serde_json::to_string(items).map_err(|e| e.to_string())?;
        let c_items = clean_cstr(&items_json);
        let c_lang = lang.filter(|l| !l.is_empty()).map(clean_cstr);
        let c_voice = voice.filter(|v| !v.is_empty()).map(clean_cstr);
        let (tx, rx) = std::sync::mpsc::sync_channel::<()>(1);
        let ctx = Box::into_raw(Box::new(tx)).cast::<c_void>();
        unsafe {
            chiba_apple_tts_speak_queue(
                queue_id,
                c_items.as_ptr(),
                c_lang.as_ref().map_or(std::ptr::null(), |s| s.as_ptr()),
                c_voice.as_ref().map_or(std::ptr::null(), |s| s.as_ptr()),
                av_rate,
                rate,
                on_done,
                ctx,
            );
        }
        let _ = rx.recv();
        Ok(())
    }

    pub fn pause() {
        unsafe { chiba_apple_tts_pause() };
    }

    pub fn resume() {
        unsafe { chiba_apple_tts_resume() };
    }

    pub fn seek(delta: i32) {
        unsafe { chiba_apple_tts_seek(delta) };
    }

    pub fn set_prefs(lang: Option<&str>, rate: f64, voice: Option<&str>) {
        let mut min = 0.0f32;
        let mut default = 0.5f32;
        let mut max = 1.0f32;
        unsafe { chiba_apple_tts_rate_bounds(&mut min, &mut default, &mut max) };
        let av_rate = ios_speech_rate(rate, min, default, max);
        let c_lang = lang.filter(|l| !l.is_empty()).map(clean_cstr);
        let c_voice = voice.filter(|v| !v.is_empty()).map(clean_cstr);
        unsafe {
            chiba_apple_tts_set_prefs(
                c_lang.as_ref().map_or(std::ptr::null(), |s| s.as_ptr()),
                c_voice.as_ref().map_or(std::ptr::null(), |s| s.as_ptr()),
                av_rate,
                rate,
            );
        }
    }

    pub fn state() -> NativeSpeechState {
        let mut queue_id = 0u64;
        let mut index = -1i32;
        let mut paused = false;
        let mut active = false;
        unsafe {
            chiba_apple_tts_state(&mut queue_id, &mut index, &mut paused, &mut active);
        }
        NativeSpeechState {
            queue_id,
            index,
            paused,
            active,
        }
    }

    pub fn stop() {
        unsafe { chiba_apple_tts_stop() };
    }

    #[cfg(target_os = "ios")]
    pub fn now_playing<R: tauri::Runtime>(
        app: &tauri::AppHandle<R>,
        title: Option<&str>,
        author: Option<&str>,
        key: Option<&str>,
        playing: bool,
        rate: f64,
    ) {
        let c_title = title.map(clean_cstr);
        let c_author = author.map(clean_cstr);
        let cover_path = key.and_then(|k| {
            let dir = &app.state::<crate::library::CoverDir>().0;
            let p = crate::edits::cover_path(dir, k);
            p.is_file().then(|| clean_cstr(&p.to_string_lossy()))
        });
        unsafe {
            chiba_apple_tts_now_playing(
                c_title.as_ref().map_or(std::ptr::null(), |s| s.as_ptr()),
                c_author.as_ref().map_or(std::ptr::null(), |s| s.as_ptr()),
                cover_path.as_ref().map_or(std::ptr::null(), |s| s.as_ptr()),
                playing,
                rate,
            );
        }
    }
}

#[cfg(any(target_os = "ios", target_os = "macos"))]
pub use apple::install_remote_events;

#[cfg(target_os = "android")]
pub mod android {
    use std::collections::HashMap;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::mpsc::SyncSender;
    use std::sync::{Mutex, OnceLock};

    use tauri::Manager;

    use super::{NativeSpeechState, NativeVoice};

    static QUEUE_WAITERS: OnceLock<Mutex<HashMap<u64, SyncSender<()>>>> = OnceLock::new();
    static NEXT_SINGLE_ID: AtomicU64 = AtomicU64::new(1_000_000_000_000);

    fn waiters() -> &'static Mutex<HashMap<u64, SyncSender<()>>> {
        QUEUE_WAITERS.get_or_init(Default::default)
    }

    pub fn on_queue_done(queue_id: u64) {
        let tx = waiters().lock().unwrap().remove(&queue_id);
        if let Some(tx) = tx {
            let _ = tx.try_send(());
        }
    }

    fn wake_all_waiters() {
        let pending = std::mem::take(&mut *waiters().lock().unwrap());
        for (_, tx) in pending {
            let _ = tx.try_send(());
        }
    }

    pub fn voices() -> Vec<NativeVoice> {
        crate::android_bridge::tts_voices()
    }

    pub fn speak(
        text: &str,
        lang: Option<&str>,
        rate: f64,
        voice: Option<&str>,
    ) -> Result<(), String> {
        if text.is_empty() {
            return Ok(());
        }
        let id = NEXT_SINGLE_ID.fetch_add(1, Ordering::Relaxed);
        speak_queue(id, &[text.to_owned()], lang, rate, voice)
    }

    pub fn speak_queue(
        queue_id: u64,
        items: &[String],
        lang: Option<&str>,
        rate: f64,
        voice: Option<&str>,
    ) -> Result<(), String> {
        wake_all_waiters();
        if items.is_empty() {
            crate::android_bridge::tts_stop();
            return Ok(());
        }
        let (tx, rx) = std::sync::mpsc::sync_channel::<()>(1);
        waiters().lock().unwrap().insert(queue_id, tx);
        match crate::android_bridge::tts_speak_queue(queue_id, items, lang, rate, voice) {
            Ok(true) => {
                let _ = rx.recv();
                Ok(())
            }
            Ok(false) => {
                waiters().lock().unwrap().remove(&queue_id);
                Ok(())
            }
            Err(e) => {
                waiters().lock().unwrap().remove(&queue_id);
                Err(e)
            }
        }
    }

    pub fn pause() {
        crate::android_bridge::tts_pause();
    }

    pub fn resume() {
        crate::android_bridge::tts_resume();
    }

    pub fn seek(delta: i32) {
        crate::android_bridge::tts_seek(delta);
    }

    pub fn set_prefs(lang: Option<&str>, rate: f64, voice: Option<&str>) {
        crate::android_bridge::tts_set_prefs(lang, rate, voice);
    }

    pub fn state() -> NativeSpeechState {
        crate::android_bridge::tts_state()
    }

    pub fn stop() {
        wake_all_waiters();
        crate::android_bridge::tts_stop();
    }

    pub fn now_playing<R: tauri::Runtime>(
        app: &tauri::AppHandle<R>,
        title: Option<&str>,
        author: Option<&str>,
        key: Option<&str>,
        playing: bool,
        rate: f64,
    ) {
        let cover_path = key.and_then(|k| {
            let dir = &app.state::<crate::library::CoverDir>().0;
            let p = crate::edits::cover_path(dir, k);
            p.is_file().then(|| p.to_string_lossy().into_owned())
        });
        crate::android_bridge::tts_now_playing(title, author, cover_path.as_deref(), playing, rate);
    }
}

/// The `spd-say` on PATH (Linux only).
#[cfg_attr(
    any(target_os = "ios", target_os = "macos", target_os = "android"),
    allow(dead_code)
)]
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
#[cfg_attr(
    any(target_os = "ios", target_os = "macos", target_os = "android"),
    allow(dead_code)
)]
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
#[cfg_attr(
    any(target_os = "ios", target_os = "macos", target_os = "android"),
    allow(dead_code)
)]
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
                quality: 0,
                default: false,
            })
        })
        .collect()
}

#[derive(Default)]
pub struct Speaking(
    #[cfg(not(any(target_os = "ios", target_os = "macos", target_os = "android")))]
    crate::speech_process::Slot,
);

#[tauri::command]
pub fn tts_available() -> bool {
    cfg!(any(
        target_os = "ios",
        target_os = "macos",
        target_os = "android"
    )) || spd_say().is_some()
}

#[tauri::command]
pub fn tts_queue_supported() -> bool {
    cfg!(any(
        target_os = "ios",
        target_os = "macos",
        target_os = "android"
    ))
}

#[tauri::command]
pub async fn tts_voices() -> Vec<NativeVoice> {
    #[cfg(any(target_os = "ios", target_os = "macos"))]
    {
        tauri::async_runtime::spawn_blocking(apple::voices)
            .await
            .unwrap_or_default()
    }
    #[cfg(target_os = "android")]
    {
        tauri::async_runtime::spawn_blocking(android::voices)
            .await
            .unwrap_or_default()
    }
    #[cfg(not(any(target_os = "ios", target_os = "macos", target_os = "android")))]
    {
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
}

/// Speak one sentence and resolve when it has been spoken, or stopped.
#[tauri::command]
pub async fn tts_speak(
    #[cfg_attr(
        any(target_os = "ios", target_os = "macos", target_os = "android"),
        allow(unused_variables)
    )]
    state: tauri::State<'_, Speaking>,
    text: String,
    lang: Option<String>,
    rate: f64,
    voice: Option<String>,
) -> Result<(), String> {
    #[cfg(any(target_os = "ios", target_os = "macos"))]
    {
        tauri::async_runtime::spawn_blocking(move || {
            apple::speak(&text, lang.as_deref(), rate, voice.as_deref())
        })
        .await
        .map_err(|e| e.to_string())?
    }
    #[cfg(target_os = "android")]
    {
        tauri::async_runtime::spawn_blocking(move || {
            android::speak(&text, lang.as_deref(), rate, voice.as_deref())
        })
        .await
        .map_err(|e| e.to_string())?
    }
    #[cfg(not(any(target_os = "ios", target_os = "macos", target_os = "android")))]
    {
        let spd = spd_say().ok_or("speech-dispatcher (spd-say) isn't installed")?;
        let args = speak_args(lang.as_deref(), rate, voice.as_deref());
        let slot = state.0.clone();
        tauri::async_runtime::spawn_blocking(move || {
            speech_process::speak(&spd, &args, &text, &slot)
        })
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
    }
}

/// Speak a queue of sentences natively on Apple and Android platforms and resolve when finished or stopped.
#[tauri::command]
pub async fn tts_speak_queue(
    #[cfg_attr(
        not(any(target_os = "ios", target_os = "macos", target_os = "android")),
        allow(unused_variables)
    )]
    queue_id: u64,
    #[cfg_attr(
        not(any(target_os = "ios", target_os = "macos", target_os = "android")),
        allow(unused_variables)
    )]
    items: Vec<String>,
    #[cfg_attr(
        not(any(target_os = "ios", target_os = "macos", target_os = "android")),
        allow(unused_variables)
    )]
    lang: Option<String>,
    #[cfg_attr(
        not(any(target_os = "ios", target_os = "macos", target_os = "android")),
        allow(unused_variables)
    )]
    rate: f64,
    #[cfg_attr(
        not(any(target_os = "ios", target_os = "macos", target_os = "android")),
        allow(unused_variables)
    )]
    voice: Option<String>,
) -> Result<(), String> {
    #[cfg(any(target_os = "ios", target_os = "macos"))]
    {
        tauri::async_runtime::spawn_blocking(move || {
            apple::speak_queue(queue_id, &items, lang.as_deref(), rate, voice.as_deref())
        })
        .await
        .map_err(|e| e.to_string())?
    }
    #[cfg(target_os = "android")]
    {
        tauri::async_runtime::spawn_blocking(move || {
            android::speak_queue(queue_id, &items, lang.as_deref(), rate, voice.as_deref())
        })
        .await
        .map_err(|e| e.to_string())?
    }
    #[cfg(not(any(target_os = "ios", target_os = "macos", target_os = "android")))]
    {
        Err("queue not supported".into())
    }
}

#[tauri::command]
pub fn tts_pause() {
    #[cfg(any(target_os = "ios", target_os = "macos"))]
    apple::pause();
    #[cfg(target_os = "android")]
    android::pause();
}

#[tauri::command]
pub fn tts_resume() {
    #[cfg(any(target_os = "ios", target_os = "macos"))]
    apple::resume();
    #[cfg(target_os = "android")]
    android::resume();
}

#[tauri::command]
pub fn tts_seek(
    #[cfg_attr(
        not(any(target_os = "ios", target_os = "macos", target_os = "android")),
        allow(unused_variables)
    )]
    delta: i32,
) {
    #[cfg(any(target_os = "ios", target_os = "macos"))]
    apple::seek(delta);
    #[cfg(target_os = "android")]
    android::seek(delta);
}

#[tauri::command]
pub fn tts_set_prefs(
    #[cfg_attr(
        not(any(target_os = "ios", target_os = "macos", target_os = "android")),
        allow(unused_variables)
    )]
    lang: Option<String>,
    #[cfg_attr(
        not(any(target_os = "ios", target_os = "macos", target_os = "android")),
        allow(unused_variables)
    )]
    rate: f64,
    #[cfg_attr(
        not(any(target_os = "ios", target_os = "macos", target_os = "android")),
        allow(unused_variables)
    )]
    voice: Option<String>,
) {
    #[cfg(any(target_os = "ios", target_os = "macos"))]
    apple::set_prefs(lang.as_deref(), rate, voice.as_deref());
    #[cfg(target_os = "android")]
    android::set_prefs(lang.as_deref(), rate, voice.as_deref());
}

#[tauri::command]
pub async fn tts_state() -> NativeSpeechState {
    #[cfg(any(target_os = "ios", target_os = "macos"))]
    {
        tauri::async_runtime::spawn_blocking(apple::state)
            .await
            .unwrap_or_default()
    }
    #[cfg(target_os = "android")]
    {
        tauri::async_runtime::spawn_blocking(android::state)
            .await
            .unwrap_or_default()
    }
    #[cfg(not(any(target_os = "ios", target_os = "macos", target_os = "android")))]
    {
        NativeSpeechState::default()
    }
}

/// Stop speaking now: end the waiting client and cancel what the native engine is saying.
#[tauri::command]
pub fn tts_stop(
    #[cfg_attr(
        any(target_os = "ios", target_os = "macos", target_os = "android"),
        allow(unused_variables)
    )]
    state: tauri::State<'_, Speaking>,
) {
    #[cfg(any(target_os = "ios", target_os = "macos"))]
    apple::stop();
    #[cfg(target_os = "android")]
    android::stop();
    #[cfg(not(any(target_os = "ios", target_os = "macos", target_os = "android")))]
    speech_process::stop(spd_say().as_deref(), &state.0);
}

#[tauri::command]
pub fn tts_now_playing<R: tauri::Runtime>(
    #[cfg_attr(
        not(any(target_os = "ios", target_os = "android")),
        allow(unused_variables)
    )]
    app: tauri::AppHandle<R>,
    #[cfg_attr(
        not(any(target_os = "ios", target_os = "android")),
        allow(unused_variables)
    )]
    title: Option<String>,
    #[cfg_attr(
        not(any(target_os = "ios", target_os = "android")),
        allow(unused_variables)
    )]
    author: Option<String>,
    #[cfg_attr(
        not(any(target_os = "ios", target_os = "android")),
        allow(unused_variables)
    )]
    key: Option<String>,
    #[cfg_attr(
        not(any(target_os = "ios", target_os = "android")),
        allow(unused_variables)
    )]
    playing: bool,
    #[cfg_attr(
        not(any(target_os = "ios", target_os = "android")),
        allow(unused_variables)
    )]
    rate: f64,
) {
    #[cfg(target_os = "ios")]
    apple::now_playing(
        &app,
        title.as_deref(),
        author.as_deref(),
        key.as_deref(),
        playing,
        rate,
    );
    #[cfg(target_os = "android")]
    android::now_playing(
        &app,
        title.as_deref(),
        author.as_deref(),
        key.as_deref(),
        playing,
        rate,
    );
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
                lang: "en-US".into(),
                quality: 0,
                default: false,
            }
        );
        assert_eq!(voices[2].lang, "en");
        assert!(parse_voices("").is_empty());
    }

    #[test]
    fn unavailable_off_linux() {
        if !cfg!(any(
            target_os = "linux",
            target_os = "ios",
            target_os = "macos",
            target_os = "android"
        )) {
            assert!(!tts_available());
        }
    }

    #[test]
    fn maps_rates_to_ios_avspeech_bounds() {
        assert!((ios_speech_rate(1.0, 0.0, 0.5, 1.0) - 0.5).abs() < 1e-6);
        assert!((ios_speech_rate(0.75, 0.0, 0.5, 1.0) - 0.375).abs() < 1e-6);
        assert!((ios_speech_rate(1.5, 0.0, 0.5, 1.0) - 0.6).abs() < 1e-6);
        assert!((ios_speech_rate(2.0, 0.0, 0.5, 1.0) - 0.7).abs() < 1e-6);
        assert!((ios_speech_rate(5.0, 0.0, 0.5, 1.0) - 1.0).abs() < 1e-6);
    }
}
