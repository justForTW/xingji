-- 0001 核心库表（需求书 8.1）。AI 扩展表见后续 0002（S4）。
CREATE TABLE IF NOT EXISTS topic(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  description TEXT,
  color TEXT,
  sort INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_topic_name_active ON topic(name) WHERE archived=0;

CREATE TABLE IF NOT EXISTS task(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  topic_id INTEGER REFERENCES topic(id),
  parent_id INTEGER REFERENCES task(id),
  title TEXT NOT NULL,
  source TEXT,
  requirement TEXT,
  acceptance TEXT,
  task_type TEXT,
  status TEXT NOT NULL DEFAULT '待办',
  priority TEXT NOT NULL DEFAULT '普通',
  start_at TEXT,
  due_at TEXT,
  completed_at TEXT,
  progress INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_task_topic ON task(topic_id);
CREATE INDEX IF NOT EXISTS ix_task_parent ON task(parent_id);
CREATE INDEX IF NOT EXISTS ix_task_status ON task(status);

CREATE TABLE IF NOT EXISTS workspace(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL REFERENCES task(id),
  root_path TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'primary',
  status TEXT NOT NULL DEFAULT 'active',
  scanned_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_workspace_task_primary ON workspace(task_id) WHERE mode='primary';
CREATE UNIQUE INDEX IF NOT EXISTS ux_workspace_path_primary ON workspace(root_path) WHERE mode='primary';

CREATE TABLE IF NOT EXISTS document(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER REFERENCES task(id),
  title TEXT NOT NULL,
  current_version_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS physical_file(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id INTEGER REFERENCES document(id),
  workspace_id INTEGER NOT NULL REFERENCES workspace(id),
  relative_path TEXT NOT NULL,
  file_identity TEXT,
  hash TEXT,
  size INTEGER,
  mtime TEXT,
  state TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(workspace_id, relative_path)
);

CREATE TABLE IF NOT EXISTS snapshot_blob(
  hash TEXT PRIMARY KEY,
  size INTEGER NOT NULL,
  storage_path TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS version(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id INTEGER NOT NULL REFERENCES document(id),
  file_id INTEGER REFERENCES physical_file(id),
  blob_hash TEXT NOT NULL REFERENCES snapshot_blob(hash),
  label TEXT,
  kind TEXT NOT NULL DEFAULT 'snapshot',
  note TEXT,
  trigger TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  protected INTEGER NOT NULL DEFAULT 0,
  restored_from INTEGER REFERENCES version(id)
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_version_label ON version(document_id, label) WHERE label IS NOT NULL;

CREATE TABLE IF NOT EXISTS result(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL REFERENCES task(id),
  version_id INTEGER NOT NULL REFERENCES version(id),
  name TEXT NOT NULL,
  result_type TEXT,
  formed_at TEXT,
  purpose TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS archive(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL REFERENCES task(id),
  manifest TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT '已归档',
  archived_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS activity(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER REFERENCES task(id),
  actor TEXT NOT NULL DEFAULT 'user',
  action TEXT NOT NULL,
  summary TEXT,
  occurred_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS config(key TEXT PRIMARY KEY, value TEXT NOT NULL);
