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

#[cfg(test)]
mod tests {
    use super::*;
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
