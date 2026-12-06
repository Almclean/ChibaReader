#[cfg(target_os = "android")]
mod android_bridge;
mod annotations;
mod books;
mod calibre;
mod dictionary;
mod edits;
mod import;
mod library;
mod lookup;
#[cfg(target_os = "macos")]
mod menu;
mod openlibrary;
mod pdf;
mod pro;
mod remove;
mod search;
mod shelves;
mod speech;
#[cfg_attr(
    any(target_os = "ios", target_os = "macos", target_os = "android"),
    allow(dead_code)
)]
mod speech_process;
mod store;
mod tint;
#[cfg(desktop)]
mod watch;
mod window;

use tauri::Manager;

/// Event sent to the window when the OS asks a running app to open a book (macOS).
pub const OPEN_FILE_EVENT: &str = "open-file";

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    // Must be the first plugin: a second launch exits before anything else starts.
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
        use tauri::Emitter;
        if let Some(path) = books::second_launch_book(argv, &cwd) {
            let _ = app.emit(OPEN_FILE_EVENT, path);
        }
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.unminimize();
            let _ = window.set_focus();
        }
    }));
    // Auto-update (#61): signed manifests on GitHub Releases; the check itself is in the UI.
    #[cfg(desktop)]
    let builder = builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(watch::Watchers::default());
    #[cfg(target_os = "android")]
    let builder = builder.plugin(android_bridge::init());
    builder
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(books::Books::default())
        .manage(books::PendingOpen::default())
        .manage(library::Scans::default())
        .manage(tint::TintCache::default())
        .manage(dictionary::Dictionary::default())
        .manage(speech::Speaking::default())
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            app.manage(store::Store::open(&dir.join("library.db"))?);
            pro::init(app.handle().clone());
            let covers = dir.join("covers");
            std::fs::create_dir_all(&covers)?;
            app.manage(library::CoverDir(covers));
            let imported = dir.join("books");
            if cfg!(mobile) {
                app.state::<store::Store>()
                    .rebase_imported(&imported)
                    .map_err(|e| format!("imported books: {e}"))?;
            }
            app.manage(import::ImportDir(imported));
            #[cfg(target_os = "macos")]
            menu::install(app)?;
            #[cfg(any(target_os = "ios", target_os = "macos"))]
            speech::install_remote_events(app.handle().clone());
            let search = search::Search::open_or_recover(
                &dir.join("search-index"),
                &app.state::<store::Store>(),
            )
            .map_err(|e| format!("search index: {e}"))?;
            app.manage(search);
            // Pick up books added or removed while the app was closed, then watch (#33).
            library::start(app.handle());
            // Index the text of anything new or changed (#38).
            search::kick(app.handle());
            #[cfg(target_os = "android")]
            android_bridge::start(app.handle());
            Ok(())
        })
        .register_asynchronous_uri_scheme_protocol(books::SCHEME, books::handle_protocol)
        .invoke_handler(tauri::generate_handler![
            books::open_book,
            books::initial_book,
            books::save_progress,
            books::book_opened,
            books::save_book_settings,
            books::recent_books,
            books::get_pref,
            books::set_pref,
            library::library_add_folder,
            library::library_folders,
            library::library_remove_folder,
            library::library_rescan,
            library::library_books,
            import::library_uses_import,
            import::library_import,
            import::library_delete_book,
            import::library_import_data,
            remove::library_remove_book,
            remove::library_removed_count,
            remove::library_restore_removed,
            edits::book_edit,
            edits::book_edit_reset,
            edits::book_set_cover,
            edits::book_set_cover_file,
            openlibrary::openlibrary_search,
            openlibrary::openlibrary_use_cover,
            search::fulltext_search,
            search::fulltext_status,
            search::fulltext_pause,
            search::book_search_sections,
            annotations::annotations_list,
            annotations::annotation_save,
            annotations::annotation_delete,
            annotations::write_export,
            annotations::share_export,
            lookup::lookup_define,
            dictionary::dictionary_define,
            speech::tts_available,
            speech::tts_queue_supported,
            speech::tts_voices,
            speech::tts_speak,
            speech::tts_speak_queue,
            speech::tts_pause,
            speech::tts_resume,
            speech::tts_seek,
            speech::tts_set_prefs,
            speech::tts_state,
            speech::tts_stop,
            speech::tts_now_playing,
            lookup::lookup_wikipedia,
            tint::cover_tint,
            shelves::shelves_list,
            shelves::shelf_create,
            shelves::shelf_rename,
            shelves::shelf_delete,
            shelves::shelf_set_book,
            window::backdrop_supported,
            window::set_backdrop,
            window::platform_info,
            window::set_system_bars,
            pro::pro_status,
            pro::pro_present_paywall,
            pro::pro_restore_purchases,
            updates_supported
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_app, _event| {
            // iPad: "Open in ChibaReader" from Files, Mail or the share sheet.
            #[cfg(target_os = "ios")]
            if let tauri::RunEvent::Opened { urls } = &_event {
                import::open_from_system(_app, urls);
            }
            // macOS file association: double-clicking an .epub or .pdf sends an Opened event.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = _event {
                use tauri::Emitter;
                let path = urls
                    .iter()
                    .filter_map(|u| u.to_file_path().ok())
                    .filter(|p| pdf::is_book_ext(p))
                    .map(|p| p.to_string_lossy().into_owned())
                    .next();
                if let Some(path) = path {
                    // Queue it for initial_book in case the window is not listening yet,
                    // and tell an already-running window directly.
                    _app.state::<books::PendingOpen>().set(path.clone());
                    let _ = _app.emit(OPEN_FILE_EVENT, path);
                }
            }
        });
}

/// Whether this copy can update itself (#61, #62): Windows and macOS installs can; on Linux only
/// the AppImage can (packages and the Flatpak update through the system). Stores update mobile.
#[tauri::command]
fn updates_supported() -> bool {
    cfg!(desktop) && (!cfg!(target_os = "linux") || std::env::var_os("APPIMAGE").is_some())
}
