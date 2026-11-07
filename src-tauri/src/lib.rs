mod books;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(books::Books::default())
        .register_asynchronous_uri_scheme_protocol(books::SCHEME, books::handle_protocol)
        .invoke_handler(tauri::generate_handler![
            books::open_book,
            books::initial_book
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
