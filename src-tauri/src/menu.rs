//! The macOS menu bar. Each custom item sends its id to the window, which runs the same command as
//! the toolbar button. Windows and Linux use the in-window toolbar and keyboard shortcuts.
use tauri::menu::{MenuBuilder, MenuItemBuilder, SubmenuBuilder};
use tauri::{App, Emitter, Runtime};

const MENU_EVENT: &str = "menu";

pub fn install<R: Runtime>(app: &App<R>) -> tauri::Result<()> {
    let item = |id: &str, label: &str, shortcut: Option<&str>| {
        let builder = MenuItemBuilder::with_id(id, label);
        match shortcut {
            Some(shortcut) => builder.accelerator(shortcut).build(app),
            None => builder.build(app),
        }
    };
    let chiba = SubmenuBuilder::new(app, "ChibaReader")
        .about(None)
        .separator()
        .item(&item("settings", "Settings…", Some("Cmd+,"))?)
        .separator()
        .services()
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .quit()
        .build()?;
    let file = SubmenuBuilder::new(app, "File")
        .item(&item("open", "Open…", Some("Cmd+O"))?)
        .item(&item("library", "Library", Some("Cmd+Shift+L"))?)
        .separator()
        .close_window()
        .build()?;
    let edit = SubmenuBuilder::new(app, "Edit")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .separator()
        .item(&item("search", "Find in Book…", Some("Cmd+F"))?)
        .build()?;
    let view = SubmenuBuilder::new(app, "View")
        .item(&item("contents", "Contents", Some("Cmd+Alt+C"))?)
        .item(&item("notes", "Notes and Highlights", Some("Cmd+Alt+N"))?)
        .separator()
        .item(&item("typography", "Typography…", Some("Cmd+T"))?)
        .item(&item("theme", "Theme…", None)?)
        .separator()
        .item(&item("bigger", "Larger Text", Some("Cmd+="))?)
        .item(&item("smaller", "Smaller Text", Some("Cmd+-"))?)
        .separator()
        .fullscreen()
        .build()?;
    let go = SubmenuBuilder::new(app, "Go")
        .item(&item("back", "Back", Some("Cmd+["))?)
        .separator()
        .item(&item("previous", "Previous Page", None)?)
        .item(&item("next", "Next Page", None)?)
        .separator()
        .item(&item("bookmark", "Bookmark This Page", Some("Cmd+B"))?)
        .build()?;
    let window = SubmenuBuilder::new(app, "Window")
        .minimize()
        .maximize()
        .build()?;
    let menu = MenuBuilder::new(app)
        .items(&[&chiba, &file, &edit, &view, &go, &window])
        .build()?;
    app.set_menu(menu)?;
    app.on_menu_event(|app, event| {
        let _ = app.emit(MENU_EVENT, event.id().0.clone());
    });
    Ok(())
}
