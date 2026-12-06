//! Window backdrop and theme (#29). Mica on Windows 11; a solid window everywhere else.
//!
//! The window is created opaque. Turning Mica on applies the effect and then makes the webview
//! background transparent so the backdrop shows through the (now translucent) app chrome. The
//! frontend only switches to translucent styles when `set_backdrop` reports success, so a window
//! without the effect never shows the desktop through it. macOS vibrancy would need Tauri's
//! `macos-private-api`, which the Mac App Store rejects, so macOS stays solid.
use serde::Serialize;
#[cfg(not(target_os = "android"))]
use tauri::Theme;
use tauri::WebviewWindow;

/// Mica needs Windows 11 (build 22000 or later).
#[cfg(windows)]
pub fn mica_supported() -> bool {
    windows_version::OsVersion::current().build >= 22000
}

#[cfg(not(windows))]
pub fn mica_supported() -> bool {
    false
}

#[tauri::command]
pub fn backdrop_supported() -> bool {
    mica_supported()
}

/// Match the title bar to the theme (or follow the OS when `dark` is `None`) and turn the Mica
/// backdrop on or off. Returns whether the backdrop is now active.
#[tauri::command]
pub fn set_backdrop(window: WebviewWindow, mica: bool, dark: Option<bool>) -> Result<bool, String> {
    #[cfg(target_os = "android")]
    {
        let _ = (&window, mica);
        crate::android_bridge::set_system_bars(dark, false);
        Ok(false)
    }
    #[cfg(not(target_os = "android"))]
    {
        window
            .set_theme(dark.map(|d| if d { Theme::Dark } else { Theme::Light }))
            .map_err(|e| e.to_string())?;
        if !mica_supported() {
            return Ok(false);
        }
        apply_mica(&window, mica)?;
        Ok(mica)
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatformInfo {
    pub os: &'static str,
    pub webview_chromium_major: Option<u32>,
    pub font_scale: Option<f64>,
}

#[tauri::command(async)]
pub fn platform_info() -> PlatformInfo {
    #[cfg(target_os = "android")]
    let (webview_chromium_major, font_scale) =
        crate::android_bridge::get_platform_info().unwrap_or((None, None));
    #[cfg(not(target_os = "android"))]
    let (webview_chromium_major, font_scale) = (None, None);

    PlatformInfo {
        os: std::env::consts::OS,
        webview_chromium_major,
        font_scale,
    }
}

#[tauri::command(async)]
pub fn set_system_bars(
    #[cfg_attr(not(target_os = "android"), allow(unused_variables))] dark: Option<bool>,
    #[cfg_attr(not(target_os = "android"), allow(unused_variables))] reading: bool,
) {
    #[cfg(target_os = "android")]
    crate::android_bridge::set_system_bars(dark, reading);
}

#[cfg(windows)]
fn apply_mica(window: &WebviewWindow, on: bool) -> Result<(), String> {
    use tauri::webview::Color;
    use tauri::window::{Effect, EffectsBuilder};
    if on {
        window
            .set_effects(EffectsBuilder::new().effect(Effect::Mica).build())
            .map_err(|e| e.to_string())?;
        window
            .set_background_color(Some(Color(0, 0, 0, 0)))
            .map_err(|e| e.to_string())
    } else {
        window.set_effects(None).map_err(|e| e.to_string())?;
        window.set_background_color(None).map_err(|e| e.to_string())
    }
}

#[cfg(not(any(windows, target_os = "android")))]
fn apply_mica(_window: &WebviewWindow, _on: bool) -> Result<(), String> {
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn mica_only_where_supported() {
        // Never claims support off Windows; on Windows it follows the build number.
        if !cfg!(windows) {
            assert!(!super::mica_supported());
        }
    }

    #[test]
    fn platform_info_reports_host_os() {
        let info = super::platform_info();
        assert_eq!(info.os, std::env::consts::OS);
    }
}
