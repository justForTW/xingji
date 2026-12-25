-- 0003 activity 扩展：办理记录内容/类型/更正留痕
ALTER TABLE activity ADD COLUMN content TEXT;
ALTER TABLE activity ADD COLUMN kind TEXT NOT NULL DEFAULT 'event';
ALTER TABLE activity ADD COLUMN corrected_at TEXT;
ALTER TABLE activity ADD COLUMN original_content TEXT;