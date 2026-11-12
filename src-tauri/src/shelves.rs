//! Shelves (#36): manual collections of books, and smart shelves whose rule (JSON owned by the
//! frontend: filter, query, recency) is evaluated live over the library.

use rusqlite::{OptionalExtension, params};
use serde::Serialize;
use tauri::State;

use crate::store::{Store, now};

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Shelf {
    pub id: i64,
    pub name: String,
    /// Smart shelf rule (JSON), or None for a manual collection.
    pub rule: Option<String>,
    /// Book keys of a manual collection, most recently added first.
    pub keys: Vec<String>,
}

impl Store {
    pub fn shelves(&self) -> rusqlite::Result<Vec<Shelf>> {
        let conn = self.conn();
        let mut stmt =
            conn.prepare("SELECT id, name, rule FROM shelves ORDER BY name COLLATE NOCASE")?;
        let shelves: Vec<(i64, String, Option<String>)> = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
            .collect::<Result<_, _>>()?;
        let mut keys =
            conn.prepare("SELECT key FROM shelf_books WHERE shelf_id = ?1 ORDER BY added_at DESC")?;
        shelves
            .into_iter()
            .map(|(id, name, rule)| {
                let keys = keys
                    .query_map([id], |r| r.get(0))?
                    .collect::<Result<Vec<String>, _>>()?;
                Ok(Shelf {
                    id,
                    name,
                    rule,
                    keys,
                })
            })
            .collect()
    }

    pub fn create_shelf(&self, name: &str, rule: Option<&str>) -> rusqlite::Result<i64> {
        let conn = self.conn();
        conn.execute(
            "INSERT INTO shelves (name, rule, created_at) VALUES (?1, ?2, ?3)",
            params![name.trim(), rule, now()],
        )?;
        Ok(conn.last_insert_rowid())
    }

    pub fn rename_shelf(&self, id: i64, name: &str) -> rusqlite::Result<()> {
        self.conn().execute(
            "UPDATE shelves SET name = ?2 WHERE id = ?1",
            params![id, name.trim()],
        )?;
        Ok(())
    }

    pub fn delete_shelf(&self, id: i64) -> rusqlite::Result<()> {
        let conn = self.conn();
        conn.execute("DELETE FROM shelf_books WHERE shelf_id = ?1", [id])?;
        conn.execute("DELETE FROM shelves WHERE id = ?1", [id])?;
        Ok(())
    }

    /// Add or remove a book from a manual collection. Smart shelves can't hold books.
    pub fn set_on_shelf(&self, id: i64, key: &str, on: bool) -> rusqlite::Result<bool> {
        let conn = self.conn();
        let manual = conn
            .query_row(
                "SELECT rule IS NULL FROM shelves WHERE id = ?1",
                [id],
                |r| r.get::<_, bool>(0),
            )
            .optional()?
            .unwrap_or(false);
        if !manual {
            return Ok(false);
        }
        if on {
            conn.execute(
                "INSERT OR IGNORE INTO shelf_books (shelf_id, key, added_at) VALUES (?1, ?2, ?3)",
                params![id, key, now()],
            )?;
        } else {
            conn.execute(
                "DELETE FROM shelf_books WHERE shelf_id = ?1 AND key = ?2",
                params![id, key],
            )?;
        }
        Ok(true)
    }
}

fn db_err(e: rusqlite::Error) -> String {
    e.to_string()
}

/// Off the main thread (`async`), so a busy store lock can't freeze the window.
#[tauri::command(async)]
pub fn shelves_list(store: State<'_, Store>) -> Result<Vec<Shelf>, String> {
    store.shelves().map_err(db_err)
}

#[tauri::command]
pub fn shelf_create(
    name: String,
    rule: Option<String>,
    store: State<'_, Store>,
) -> Result<i64, String> {
    if name.trim().is_empty() {
        return Err("A shelf needs a name.".into());
    }
    store.create_shelf(&name, rule.as_deref()).map_err(db_err)
}

#[tauri::command]
pub fn shelf_rename(id: i64, name: String, store: State<'_, Store>) -> Result<(), String> {
    if name.trim().is_empty() {
        return Err("A shelf needs a name.".into());
    }
    store.rename_shelf(id, &name).map_err(db_err)
}

#[tauri::command]
pub fn shelf_delete(id: i64, store: State<'_, Store>) -> Result<(), String> {
    store.delete_shelf(id).map_err(db_err)
}

#[tauri::command]
pub fn shelf_set_book(
    id: i64,
    key: String,
    on: bool,
    store: State<'_, Store>,
) -> Result<bool, String> {
    store.set_on_shelf(id, &key, on).map_err(db_err)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn collections_hold_books_and_smart_shelves_do_not() {
        let store = Store::in_memory();
        let earthsea = store.create_shelf(" Earthsea ", None).unwrap();
        let smart = store
            .create_shelf("Unfinished", Some(r#"{"filter":"reading"}"#))
            .unwrap();
        assert!(store.set_on_shelf(earthsea, "k1", true).unwrap());
        assert!(store.set_on_shelf(earthsea, "k2", true).unwrap());
        assert!(
            store.set_on_shelf(earthsea, "k1", true).unwrap(),
            "adding twice is harmless"
        );
        assert!(
            !store.set_on_shelf(smart, "k1", true).unwrap(),
            "smart shelves are computed"
        );
        let shelves = store.shelves().unwrap();
        assert_eq!(
            shelves.iter().map(|s| s.name.as_str()).collect::<Vec<_>>(),
            ["Earthsea", "Unfinished"]
        );
        assert_eq!(shelves[0].keys.len(), 2);
        assert!(shelves[1].keys.is_empty());
        assert_eq!(shelves[1].rule.as_deref(), Some(r#"{"filter":"reading"}"#));

        store.set_on_shelf(earthsea, "k2", false).unwrap();
        store.rename_shelf(earthsea, "Earthsea Cycle").unwrap();
        let shelves = store.shelves().unwrap();
        assert_eq!(shelves[0].name, "Earthsea Cycle");
        assert_eq!(shelves[0].keys, vec!["k1"]);

        store.delete_shelf(earthsea).unwrap();
        assert_eq!(store.shelves().unwrap().len(), 1);
    }
}
