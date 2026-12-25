-- 0007 S5：全文检索 FTS5（trigram，CJK 子串召回）+ 提醒记录
CREATE VIRTUAL TABLE IF NOT EXISTS search_index USING fts5(
  kind UNINDEXED,
  ref_id UNINDEXED,
  title,
  body,
  path UNINDEXED,
  task_id UNINDEXED,
  locator UNINDEXED,
  tokenize='trigram'
);

CREATE TABLE IF NOT EXISTS reminder(
  task_id INTEGER PRIMARY KEY,
  snoozed_until TEXT,
  dismissed INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);