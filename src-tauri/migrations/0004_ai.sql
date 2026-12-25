-- 0004 AI 核心表（S4a 一次性建好，S4b/c/d 复用；凭据仅 secret_ref 引用系统钥匙串）
CREATE TABLE IF NOT EXISTS model_provider(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  provider TEXT NOT NULL,
  protocol TEXT NOT NULL,
  base_url TEXT NOT NULL,
  secret_ref TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS model(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider_id INTEGER NOT NULL REFERENCES model_provider(id),
  model_key TEXT NOT NULL,
  context_limit INTEGER,
  capabilities TEXT,
  timeout_ms INTEGER NOT NULL DEFAULT 30000,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS model_route(
  scenario TEXT PRIMARY KEY,
  model_id INTEGER NOT NULL REFERENCES model(id),
  fallback_id INTEGER REFERENCES model(id),
  config_json TEXT
);

CREATE TABLE IF NOT EXISTS model_metric(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id TEXT,
  model_id INTEGER NOT NULL REFERENCES model(id),
  scenario TEXT,
  input_tokens INTEGER,
  output_tokens INTEGER,
  latency_ms INTEGER,
  ttft_ms INTEGER,
  outcome TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS access_grant(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  canonical_root TEXT NOT NULL,
  scope TEXT,
  mode TEXT NOT NULL DEFAULT 'read',
  expires_at TEXT,
  revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS ai_job(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  reference_id INTEGER,
  status TEXT NOT NULL DEFAULT 'pending',
  retry_count INTEGER NOT NULL DEFAULT 0,
  input_hash TEXT,
  started_at TEXT,
  completed_at TEXT,
  error TEXT
);

CREATE TABLE IF NOT EXISTS ai_change_summary(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id INTEGER NOT NULL,
  from_version_id INTEGER,
  to_version_id INTEGER NOT NULL,
  model_id INTEGER,
  prompt_version TEXT,
  status TEXT NOT NULL DEFAULT '待处理',
  summary_json TEXT,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_change_summary_idem
  ON ai_change_summary(document_id, from_version_id, to_version_id, model_id, prompt_version);

CREATE TABLE IF NOT EXISTS ai_session(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT,
  model_id INTEGER,
  scope_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS ai_message(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER NOT NULL REFERENCES ai_session(id),
  role TEXT NOT NULL,
  content TEXT,
  status TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS ai_tool_call(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER NOT NULL,
  message_id INTEGER,
  tool TEXT NOT NULL,
  result_status TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS ai_citation(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  message_id INTEGER NOT NULL,
  file_id INTEGER,
  version_id INTEGER,
  locator TEXT
);

CREATE TABLE IF NOT EXISTS period_summary(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  period_kind TEXT NOT NULL,
  "start" TEXT NOT NULL,
  "end" TEXT NOT NULL,
  scope_json TEXT,
  model_id INTEGER,
  prompt_version TEXT,
  status TEXT NOT NULL DEFAULT '待处理',
  content_json TEXT,
  original_json TEXT,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);