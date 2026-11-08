mod books;
mod store;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(books::Books::default())
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            app.manage(store::Store::open(&dir.join("library.db"))?);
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
            books::set_pref
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
