use serde::Serialize;

/// Free-tier active library limit on iOS before one-time Pro unlock is required.
pub const FREE_BOOK_LIMIT: usize = 10;

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ProStatus {
    pub is_pro: bool,
    pub supported: bool,
    pub free_book_limit: usize,
    pub active_books: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreResult {
    pub status: String,
    pub is_pro: bool,
    pub message: String,
}

#[cfg(target_os = "ios")]
mod ios {
    use std::ffi::{CStr, c_char};
    use std::sync::mpsc::{SyncSender, sync_channel};
    use std::sync::{Mutex, OnceLock};

    use tauri::Emitter;

    #[derive(Copy, Clone)]
    struct StoreHandlers {
        init: extern "C" fn(extern "C" fn(bool)),
        is_pro: extern "C" fn() -> bool,
        present_paywall: extern "C" fn(),
        restore: extern "C" fn(extern "C" fn(i32, *const c_char)),
    }

    static APP: OnceLock<Mutex<Option<tauri::AppHandle>>> = OnceLock::new();
    static RESTORE_TX: OnceLock<Mutex<Option<SyncSender<(i32, String)>>>> = OnceLock::new();
    static HANDLERS: OnceLock<StoreHandlers> = OnceLock::new();

    fn app_slot() -> &'static Mutex<Option<tauri::AppHandle>> {
        APP.get_or_init(|| Mutex::new(None))
    }

    fn restore_slot() -> &'static Mutex<Option<SyncSender<(i32, String)>>> {
        RESTORE_TX.get_or_init(|| Mutex::new(None))
    }

    #[unsafe(no_mangle)]
    pub extern "C" fn chiba_store_register(
        init: extern "C" fn(extern "C" fn(bool)),
        is_pro: extern "C" fn() -> bool,
        present_paywall: extern "C" fn(),
        restore: extern "C" fn(extern "C" fn(i32, *const c_char)),
    ) {
        let _ = HANDLERS.set(StoreHandlers {
            init,
            is_pro,
            present_paywall,
            restore,
        });
    }

    extern "C" fn on_pro_status(is_pro: bool) {
        if let Some(app) = app_slot().lock().ok().and_then(|g| g.clone()) {
            let _ = app.emit("pro-status-changed", serde_json::json!({ "isPro": is_pro }));
        }
    }

    extern "C" fn on_restore_done(code: i32, msg: *const c_char) {
        let message = if msg.is_null() {
            String::new()
        } else {
            unsafe { CStr::from_ptr(msg) }
                .to_string_lossy()
                .into_owned()
        };
        if let Ok(mut guard) = restore_slot().lock()
            && let Some(tx) = guard.take()
        {
            let _ = tx.send((code, message));
        }
    }

    pub fn init(app: tauri::AppHandle) {
        if let Ok(mut guard) = app_slot().lock() {
            *guard = Some(app);
        }
        if let Some(h) = HANDLERS.get() {
            (h.init)(on_pro_status);
        }
    }

    pub fn is_pro() -> bool {
        HANDLERS.get().is_some_and(|h| (h.is_pro)())
    }

    pub fn present_paywall() {
        if let Some(h) = HANDLERS.get() {
            (h.present_paywall)();
        }
    }

    pub async fn restore_purchases() -> super::RestoreResult {
        let Some(h) = HANDLERS.get().copied() else {
            return super::RestoreResult {
                status: "failed".into(),
                is_pro: false,
                message: "StoreKit manager is not initialized.".into(),
            };
        };
        let rx = {
            let mut guard = match restore_slot().lock() {
                Ok(g) => g,
                Err(_) => {
                    return super::RestoreResult {
                        status: "failed".into(),
                        is_pro: is_pro(),
                        message: "Restore failed: store lock unavailable.".into(),
                    };
                }
            };
            if guard.is_some() {
                return super::RestoreResult {
                    status: "failed".into(),
                    is_pro: is_pro(),
                    message: "A restore request is already in progress.".into(),
                };
            }
            let (tx, rx) = sync_channel(1);
            *guard = Some(tx);
            rx
        };

        (h.restore)(on_restore_done);

        match tauri::async_runtime::spawn_blocking(move || rx.recv()).await {
            Ok(Ok((0, message))) => super::RestoreResult {
                status: "restored".into(),
                is_pro: true,
                message,
            },
            Ok(Ok((1, message))) => super::RestoreResult {
                status: "notFound".into(),
                is_pro: false,
                message,
            },
            Ok(Ok((_, message))) => super::RestoreResult {
                status: "failed".into(),
                is_pro: is_pro(),
                message,
            },
            _ => super::RestoreResult {
                status: "failed".into(),
                is_pro: is_pro(),
                message: "Restore request was interrupted.".into(),
            },
        }
    }
}

#[cfg(not(target_os = "ios"))]
mod desktop {
    pub fn init(_app: tauri::AppHandle) {}

    pub fn is_pro() -> bool {
        true
    }

    pub fn present_paywall() {}

    pub async fn restore_purchases() -> super::RestoreResult {
        super::RestoreResult {
            status: "restored".into(),
            is_pro: true,
            message: "Pro features are included on desktop.".into(),
        }
    }
}

#[cfg(not(target_os = "ios"))]
use desktop as platform;
#[cfg(target_os = "ios")]
use ios as platform;

pub fn init(app: tauri::AppHandle) {
    platform::init(app);
}

pub fn is_pro() -> bool {
    platform::is_pro()
}

pub fn present_paywall() {
    platform::present_paywall();
}

#[tauri::command]
pub fn pro_status(store: tauri::State<'_, crate::store::Store>) -> ProStatus {
    let active_books = store.active_book_count().unwrap_or(0);
    ProStatus {
        is_pro: is_pro(),
        supported: cfg!(target_os = "ios"),
        free_book_limit: FREE_BOOK_LIMIT,
        active_books,
    }
}

#[tauri::command]
pub fn pro_present_paywall() {
    present_paywall();
}

#[tauri::command]
pub async fn pro_restore_purchases() -> RestoreResult {
    platform::restore_purchases().await
}
