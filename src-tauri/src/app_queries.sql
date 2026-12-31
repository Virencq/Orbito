ALTER TABLE sessions ADD COLUMN pi_id TEXT
CREATE TABLE IF NOT EXISTS run_history (id INTEGER PRIMARY KEY,task TEXT,project TEXT,agent TEXT,at INTEGER,status TEXT,elapsed INTEGER,tools INTEGER,tokens INTEGER,content TEXT); CREATE INDEX IF NOT EXISTS history_project ON run_history(project,at); CREATE TABLE IF NOT EXISTS checkpoints (id INTEGER PRIMARY KEY,project TEXT,root TEXT,file TEXT,at INTEGER,content TEXT); CREATE TABLE IF NOT EXISTS sessions ( id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '', pi_id TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL ); CREATE TABLE IF NOT EXISTS messages ( id TEXT PRIMARY KEY, session_id TEXT NOT NULL, role TEXT NOT NULL, parts TEXT NOT NULL DEFAULT '[]', info TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL, FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE ); CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id); CREATE INDEX IF NOT EXISTS idx_messages_created ON messages(created_at); CREATE TABLE IF NOT EXISTS app_settings ( key TEXT PRIMARY KEY, value TEXT NOT NULL );
DELETE FROM messages WHERE id = ?
DELETE FROM messages WHERE session_id = ?
DELETE FROM sessions WHERE id = ?
DELETE FROM sessions WHERE id IN (SELECT value->>'id' FROM json_each(?))
INSERT INTO checkpoints(project,root,file,at,content) SELECT ?,?,?,?,? WHERE (SELECT content FROM checkpoints WHERE project=? AND root=? AND file=? ORDER BY id DESC LIMIT 1) IS NOT ?
INSERT INTO messages (id, session_id, role, parts, info, created_at) VALUES (?, ?, ?, ?, ?, ?)
INSERT INTO messages (id, session_id, role, parts, info, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET parts = excluded.parts, info = excluded.info
INSERT INTO messages (id, session_id, role, parts, info, created_at) VALUES (?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?)
INSERT INTO messages(id,session_id,role,parts,info,created_at) SELECT value->>'id',value->>'session_id',value->>'role',value->>'parts',value->>'info',value->>'created_at' FROM json_each(?)
INSERT INTO run_history (task,project,agent,at,status,elapsed,tools,tokens,content) VALUES (?,?,?,?,?,?,?,?,?)
INSERT INTO sessions (id, title, model, pi_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
INSERT INTO sessions(id,title,model,created_at,updated_at) SELECT value->>'id',value->>'title',value->>'model',value->>'created_at',value->>'updated_at' FROM json_each(?)
INSERT OR IGNORE INTO sessions (id,title,created_at,updated_at) VALUES (?,?,?,?)
INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)
PRAGMA journal_mode=WAL
PRAGMA table_info(sessions)
SELECT * FROM checkpoints WHERE project IN (SELECT value FROM json_each(?)) AND root=? ORDER BY id DESC LIMIT 40
SELECT * FROM messages
SELECT * FROM messages WHERE session_id = ? ORDER BY created_at ASC, rowid ASC
SELECT * FROM messages WHERE session_id = ? ORDER BY created_at ASC, rowid ASC LIMIT 1
SELECT * FROM run_history WHERE (?='' OR project IN (SELECT value FROM json_each(?))) ORDER BY id DESC LIMIT 100
SELECT * FROM sessions ORDER BY updated_at DESC
SELECT * FROM sessions WHERE id = ?
SELECT id FROM messages WHERE session_id = ?
SELECT id FROM sessions
SELECT id,title,model,created_at,updated_at FROM sessions
SELECT label,detail FROM ( SELECT s.title AS label, m.parts AS detail,m.created_at AS at FROM messages m JOIN sessions s ON s.id=m.session_id WHERE m.parts LIKE ? ESCAPE '\' UNION ALL SELECT agent || ' · ' || status, content,at FROM run_history WHERE content LIKE ? ESCAPE '\' ) ORDER BY at DESC LIMIT 30
SELECT role FROM messages WHERE session_id = ? ORDER BY created_at ASC, rowid ASC LIMIT 1
SELECT value FROM app_settings WHERE key=?
UPDATE sessions SET updated_at=MAX(updated_at,?) WHERE id=?
UPDATE sessions SET updated_at = ? WHERE id = ?
UPDATE sessions SET title = ?, updated_at = ? WHERE id = ?
UPDATE sessions SET model = ?, updated_at = ? WHERE id = ?
UPDATE sessions SET title = ?, model = ?, updated_at = ? WHERE id = ?
UPDATE sessions SET pi_id = ?, updated_at = ? WHERE id = ?
UPDATE sessions SET title = ?, pi_id = ?, updated_at = ? WHERE id = ?
UPDATE sessions SET model = ?, pi_id = ?, updated_at = ? WHERE id = ?
UPDATE sessions SET title = ?, model = ?, pi_id = ?, updated_at = ? WHERE id = ?
