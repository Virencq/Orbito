use serde_json::{json, Value};
use sqlx::{Column, Row, ValueRef};

// Only pre-reviewed statements for the preloaded app database cross IPC.
// Dynamic shapes can vary only in their number of bound placeholders.
fn approved(query: &str, count: usize, select: bool) -> bool {
    if query.len() > 128_000 || count > 32766 || query.matches('?').count() != count {
        return false;
    }
    let reads = query.starts_with("SELECT ") || query == "PRAGMA table_info(sessions)";
    if reads != select {
        return false;
    }
    if include_str!("app_queries.sql").lines().any(|q| q == query) {
        return true;
    }
    if count == 0 || select {
        return false;
    }
    if query.starts_with("DELETE FROM messages WHERE id IN (") {
        return query
            == format!(
                "DELETE FROM messages WHERE id IN ({})",
                vec!["?"; count].join(", ")
            );
    }
    count <= 600
        && count % 6 == 0
        && query
            == format!(
        "INSERT OR IGNORE INTO messages (id,session_id,role,parts,info,created_at) VALUES {}",
        vec!["(?,?,?,?,?,?)"; count/6].join(","))
}

#[tauri::command]
pub async fn app_query(
    state: tauri::State<'_, tauri_plugin_sql::DbInstances>,
    query: String,
    values: Vec<Value>,
    select: bool,
) -> Result<Value, String> {
    let sql = query.split_whitespace().collect::<Vec<_>>().join(" ");
    if !approved(&sql, values.len(), select) {
        return Err("Unsupported application query".into());
    }
    let pool = state
        .0
        .read()
        .await
        .get("sqlite:snotra.db")
        .map(|tauri_plugin_sql::DbPool::Sqlite(pool)| pool.clone())
        .ok_or("Application database unavailable")?;
    let mut stmt = sqlx::query(&sql);
    for value in values {
        stmt = match value {
            Value::Null => stmt.bind(None::<String>),
            Value::String(s) => stmt.bind(s),
            Value::Number(n) if n.is_f64() => stmt.bind(n.as_f64().ok_or("Expected real")?),
            Value::Number(n) => stmt.bind(n.as_i64().ok_or("Expected integer")?),
            Value::Bool(b) => stmt.bind(b),
            _ => return Err("Expected scalar parameter".into()),
        };
    }
    if !select {
        let result = stmt.execute(&pool).await.map_err(|e| e.to_string())?;
        return Ok(json!({"rowsAffected": result.rows_affected()}));
    }
    let mut output = Vec::new();
    for row in stmt.fetch_all(&pool).await.map_err(|e| e.to_string())? {
        let mut object = serde_json::Map::new();
        for (i, col) in row.columns().iter().enumerate() {
            let value = if row.try_get_raw(i).map_err(|e| e.to_string())?.is_null() {
                Value::Null
            } else if let Ok(n) = row.try_get::<i64, _>(i) {
                json!(n)
            } else if let Ok(n) = row.try_get::<f64, _>(i) {
                json!(n)
            } else {
                Value::String(row.try_get::<String, _>(i).map_err(|e| e.to_string())?)
            };
            object.insert(col.name().into(), value);
        }
        output.push(Value::Object(object));
    }
    Ok(Value::Array(output))
}


// A replacement turn and retirement of the old branch are one transaction.
// All IDs are scoped to the conversation; arbitrary SQL never crosses IPC.
#[tauri::command]
pub async fn replace_edited_turn(
    state: tauri::State<'_, tauri_plugin_sql::DbInstances>,
    session_id: String,
    previous_ids: Vec<String>,
    rows: Vec<EditedMessage>,
) -> Result<(), String> {
    let pool = state.0.read().await.get("sqlite:snotra.db")
        .map(|tauri_plugin_sql::DbPool::Sqlite(pool)| pool.clone())
        .ok_or("Application database unavailable")?;
    replace_edited_turn_in_pool(&pool, session_id, previous_ids, rows).await
}

async fn replace_edited_turn_in_pool(
    pool: &sqlx::SqlitePool,
    session_id: String,
    previous_ids: Vec<String>,
    rows: Vec<EditedMessage>,
) -> Result<(), String> {
    if rows.len() != 2 || rows[0].role != "user" || rows[1].role != "assistant"
        || rows[0].id == rows[1].id || previous_ids.is_empty()
        || rows.iter().any(|row| previous_ids.contains(&row.id)) {
        return Err("Invalid edited turn".into());
    }
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;
    for id in previous_ids {
        let result = sqlx::query("DELETE FROM messages WHERE session_id = ? AND id = ?")
            .bind(&session_id).bind(id).execute(&mut *tx).await.map_err(|e| e.to_string())?;
        if result.rows_affected() != 1 { return Err("Original conversation changed; edit not saved".into()); }
    }
    for row in rows {
        sqlx::query("INSERT INTO messages (id, session_id, role, parts, info, created_at) VALUES (?, ?, ?, ?, ?, ?)")
            .bind(row.id).bind(&session_id).bind(row.role).bind(row.parts)
            .bind(row.info).bind(row.created_at).execute(&mut *tx).await.map_err(|e| e.to_string())?;
    }
    tx.commit().await.map_err(|e| e.to_string())
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditedMessage {
    id: String,
    role: String,
    parts: String,
    info: String,
    created_at: i64,
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn edited_turn_is_atomic_and_session_scoped() {
        tauri::async_runtime::block_on(async {
            let pool = sqlx::sqlite::SqlitePoolOptions::new().max_connections(1)
                .connect("sqlite::memory:").await.unwrap();
            sqlx::query("CREATE TABLE messages (id TEXT PRIMARY KEY, session_id TEXT, role TEXT, parts TEXT, info TEXT, created_at INTEGER)")
                .execute(&pool).await.unwrap();
            sqlx::query("INSERT INTO messages VALUES ('old','chat','user','[]','{}',1), ('other','another','assistant','[]','{}',1)")
                .execute(&pool).await.unwrap();
            let row = |id: &str, role: &str| EditedMessage {
                id: id.into(), role: role.into(), parts: "[]".into(), info: "{}".into(), created_at: 2,
            };
            // Second insert conflicts; deletion and first insert must roll back.
            assert!(replace_edited_turn_in_pool(&pool, "chat".into(), vec!["old".into()],
                vec![row("new", "user"), row("other", "assistant")]).await.is_err());
            let ids: Vec<String> = sqlx::query_scalar("SELECT id FROM messages ORDER BY id").fetch_all(&pool).await.unwrap();
            assert_eq!(ids, vec!["old".to_string(), "other".to_string()]);
            // No cross-session deletions.
            assert!(replace_edited_turn_in_pool(&pool, "chat".into(), vec!["other".into()],
                vec![row("new", "user"), row("answer", "assistant")]).await.is_err());
            replace_edited_turn_in_pool(&pool, "chat".into(), vec!["old".into()],
                vec![row("new", "user"), row("answer", "assistant")]).await.unwrap();
            let ids: Vec<String> = sqlx::query_scalar("SELECT id FROM messages ORDER BY id").fetch_all(&pool).await.unwrap();
            assert_eq!(ids, vec!["answer".to_string(), "new".to_string(), "other".to_string()]);
        });
    }

    #[test]
    fn only_known_bound_shapes() {
        assert!(approved(
            "DELETE FROM messages WHERE id IN (?, ?)",
            2,
            false
        ));
        assert!(!approved(
            "DELETE FROM messages WHERE id IN (?) OR 1=1",
            1,
            false
        ));
        assert!(!approved(
            "SELECT * FROM messages; DELETE FROM sessions",
            0,
            true
        ));
        assert!(!approved("ATTACH DATABASE ? AS other", 1, false));
        assert!(approved("SELECT * FROM messages", 0, true));
    }
}
