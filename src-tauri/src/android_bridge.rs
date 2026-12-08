//! Android JNI plugin bridge (#157): connects Rust commands and background workers to
//! `ChibaAndroidPlugin` via Tauri's mobile plugin API and a persistent event `Channel`.

use std::path::Path;
use std::sync::OnceLock;

use serde::Deserialize;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::plugin::{Builder, PluginHandle, TauriPlugin};
use tauri::{AppHandle, Emitter, Manager, Runtime};

#[allow(dead_code)]
pub struct AndroidPlugin<R: Runtime>(pub PluginHandle<R>);

trait BridgeBackend: Send + Sync {
    fn call(&self, command: &str, payload: serde_json::Value) -> Result<serde_json::Value, String>;
    fn start_channel(&self);
}

struct Bridge<R: Runtime> {
    app: AppHandle<R>,
    handle: PluginHandle<R>,
}

impl<R: Runtime> BridgeBackend for Bridge<R> {
    fn call(&self, command: &str, payload: serde_json::Value) -> Result<serde_json::Value, String> {
        self.handle
            .run_mobile_plugin::<serde_json::Value>(command, payload)
            .map_err(|e| e.to_string())
    }

    fn start_channel(&self) {
        let app = self.app.clone();
        let channel: Channel<InvokeResponseBody> = Channel::new(move |body: InvokeResponseBody| {
            if let InvokeResponseBody::Json(json) = body
                && let Ok(val) = serde_json::from_str::<serde_json::Value>(&json)
            {
                handle_event(&app, &val);
            }
            Ok(())
        });
        let _ = self.handle.run_mobile_plugin::<serde_json::Value>(
            "registerEventChannel",
            serde_json::json!({ "channel": channel }),
        );
    }
}

static BRIDGE: OnceLock<Box<dyn BridgeBackend>> = OnceLock::new();

fn handle_event<R: Runtime>(app: &AppHandle<R>, val: &serde_json::Value) {
    match val.get("type").and_then(|t| t.as_str()) {
        Some("ttsProgress") => {
            let queue_id = val.get("queueId").and_then(|v| v.as_u64()).unwrap_or(0);
            let index = val.get("index").and_then(|v| v.as_i64()).unwrap_or(-1) as i32;
            let paused = val.get("paused").and_then(|v| v.as_bool()).unwrap_or(false);
            if queue_id != 0 {
                let _ = app.emit(
                    "tts-progress",
                    crate::speech::NativeSpeechProgress {
                        queue_id,
                        index,
                        paused,
                    },
                );
            }
        }
        Some("ttsQueueDone") => {
            let queue_id = val.get("queueId").and_then(|v| v.as_u64()).unwrap_or(0);
            crate::speech::android::on_queue_done(queue_id);
        }
        Some("ttsRemote") => {
            if let Some(action) = val.get("action").and_then(|v| v.as_str()) {
                let _ = app.emit("tts-remote", action);
            }
        }
        Some("openIntent") => {
            if let Some(items) = val.get("paths").and_then(|v| v.as_array()) {
                let paths: Vec<String> = items
                    .iter()
                    .filter_map(|v| v.as_str().map(str::to_owned))
                    .collect();
                if !paths.is_empty() {
                    crate::import::open_from_system_paths(app, paths);
                }
            }
        }
        _ => {}
    }
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("chiba-android")
        .setup(|app, api| {
            let handle =
                api.register_android_plugin("dev.chibareader.app", "ChibaAndroidPlugin")?;
            let _ = BRIDGE.set(Box::new(Bridge {
                app: app.clone(),
                handle: handle.clone(),
            }));
            app.manage(AndroidPlugin(handle));
            Ok(())
        })
        .build()
}

/// Register the event channel once `lib.rs` setup has managed app state (`Store`, `ImportDir`,
/// `CoverDir`, `Search`) so any buffered `openIntent` paths can be imported immediately.
pub fn start<R: Runtime>(_app: &AppHandle<R>) {
    if let Some(bridge) = BRIDGE.get() {
        bridge.start_channel();
    }
}

fn call(command: &str, payload: serde_json::Value) -> Result<serde_json::Value, String> {
    BRIDGE
        .get()
        .ok_or_else(|| "Android plugin bridge is not initialized.".to_string())?
        .call(command, payload)
}

#[derive(Deserialize)]
struct CopyReply {
    path: String,
}

pub fn copy_content_uri(uri: &str, dest_dir: &Path) -> Result<String, String> {
    std::fs::create_dir_all(dest_dir).map_err(|e| e.to_string())?;
    let val = call(
        "copyContentUri",
        serde_json::json!({
            "uri": uri,
            "destDir": dest_dir.to_string_lossy(),
        }),
    )?;
    let reply: CopyReply = serde_json::from_value(val).map_err(|e| e.to_string())?;
    Ok(reply.path)
}

#[derive(Deserialize)]
struct OkReply {
    ok: bool,
}

pub fn extract_asset(asset_path: &str, dest_path: &Path) -> Result<bool, String> {
    if let Some(parent) = dest_path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let val = call(
        "extractAsset",
        serde_json::json!({
            "assetPath": asset_path,
            "destPath": dest_path.to_string_lossy(),
        }),
    )?;
    let reply: OkReply = serde_json::from_value(val).map_err(|e| e.to_string())?;
    Ok(reply.ok)
}

#[derive(Deserialize)]
struct ShareReply {
    shared: bool,
}

pub fn share_file(path: &Path, mime_type: &str, title: Option<&str>) -> Result<bool, String> {
    let val = call(
        "shareFile",
        serde_json::json!({
            "path": path.to_string_lossy(),
            "mimeType": mime_type,
            "title": title,
        }),
    )?;
    let reply: ShareReply = serde_json::from_value(val).map_err(|e| e.to_string())?;
    Ok(reply.shared)
}

pub fn pdf_render_cover(pdf_path: &Path, out_jpg: &Path, target_height: i32) -> bool {
    if let Some(parent) = out_jpg.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    call(
        "pdfRenderCover",
        serde_json::json!({
            "pdfPath": pdf_path.to_string_lossy(),
            "outJpgPath": out_jpg.to_string_lossy(),
            "targetHeight": target_height,
        }),
    )
    .ok()
    .and_then(|v| serde_json::from_value::<OkReply>(v).ok())
    .is_some_and(|r| r.ok)
}

pub fn decode_image_to_jpeg(path: &Path, out_jpg: &Path) -> Result<Vec<u8>, String> {
    if let Some(parent) = out_jpg.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let res = call(
        "decodeImageToJpeg",
        serde_json::json!({
            "path": path.to_string_lossy(),
            "outJpgPath": out_jpg.to_string_lossy(),
        }),
    );
    let ok = match res.and_then(|v| serde_json::from_value::<OkReply>(v).map_err(|e| e.to_string()))
    {
        Ok(reply) => reply.ok,
        Err(e) => {
            let _ = std::fs::remove_file(out_jpg);
            return Err(e);
        }
    };
    if !ok {
        let _ = std::fs::remove_file(out_jpg);
        return Err("That image couldn't be converted.".into());
    }
    let bytes = std::fs::read(out_jpg).map_err(|e| e.to_string());
    let _ = std::fs::remove_file(out_jpg);
    bytes
}

#[derive(Deserialize)]
struct VoicesReply {
    voices: Vec<crate::speech::NativeVoice>,
}

pub fn tts_voices() -> Vec<crate::speech::NativeVoice> {
    call("ttsVoices", serde_json::json!({}))
        .ok()
        .and_then(|v| serde_json::from_value::<VoicesReply>(v).ok())
        .map(|r| r.voices)
        .unwrap_or_default()
}

#[derive(Deserialize)]
struct StartedReply {
    #[serde(default = "default_true")]
    started: bool,
}

fn default_true() -> bool {
    true
}

pub fn tts_speak_queue(
    queue_id: u64,
    items: &[String],
    lang: Option<&str>,
    rate: f64,
    voice: Option<&str>,
) -> Result<bool, String> {
    let val = call(
        "ttsSpeakQueue",
        serde_json::json!({
            "queueId": queue_id,
            "items": items,
            "lang": lang,
            "voiceId": voice,
            "rate": rate,
        }),
    )?;
    let reply: StartedReply = serde_json::from_value(val).unwrap_or(StartedReply { started: true });
    Ok(reply.started)
}

pub fn tts_pause() {
    let _ = call("ttsPause", serde_json::json!({}));
}

pub fn tts_resume() {
    let _ = call("ttsResume", serde_json::json!({}));
}

pub fn tts_seek(delta: i32) {
    let _ = call("ttsSeek", serde_json::json!({ "delta": delta }));
}

pub fn tts_set_prefs(lang: Option<&str>, rate: f64, voice: Option<&str>) {
    let _ = call(
        "ttsSetPrefs",
        serde_json::json!({
            "lang": lang,
            "voiceId": voice,
            "rate": rate,
        }),
    );
}

pub fn tts_state() -> crate::speech::NativeSpeechState {
    call("ttsState", serde_json::json!({}))
        .ok()
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default()
}

pub fn tts_stop() {
    let _ = call("ttsStop", serde_json::json!({}));
}

pub fn tts_now_playing(
    title: Option<&str>,
    author: Option<&str>,
    cover_path: Option<&str>,
    playing: bool,
    rate: f64,
) {
    let _ = call(
        "ttsNowPlaying",
        serde_json::json!({
            "title": title,
            "author": author,
            "coverPath": cover_path,
            "playing": playing,
            "rate": rate,
        }),
    );
}

pub fn set_system_bars(dark: Option<bool>, reading: bool) {
    let _ = call(
        "setSystemBars",
        serde_json::json!({
            "dark": dark,
            "reading": reading,
        }),
    );
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PlatformInfoReply {
    chromium_major: Option<u32>,
    font_scale: Option<f64>,
}

pub fn get_platform_info() -> Option<(Option<u32>, Option<f64>)> {
    let val = call("getPlatformInfo", serde_json::json!({})).ok()?;
    let reply: PlatformInfoReply = serde_json::from_value(val).ok()?;
    Some((reply.chromium_major, reply.font_scale))
}
