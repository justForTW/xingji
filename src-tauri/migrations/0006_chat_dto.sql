-- 0006 S4c 对话 DTO 对齐：会话 scope(JSON)/updated_at；引用 task_id/label；工具调用 detail
ALTER TABLE ai_session ADD COLUMN scope_json TEXT;
ALTER TABLE ai_session ADD COLUMN updated_at TEXT;
ALTER TABLE ai_citation ADD COLUMN task_id INTEGER;
ALTER TABLE ai_citation ADD COLUMN label TEXT;
ALTER TABLE ai_tool_call ADD COLUMN detail TEXT;