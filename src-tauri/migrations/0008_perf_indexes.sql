-- 0008 性能索引：消除 list_tasks 相关子查询（file_count/version_count）的逐行全表扫描（NFR-02）
CREATE INDEX IF NOT EXISTS ix_document_task ON document(task_id);
CREATE INDEX IF NOT EXISTS ix_version_document ON version(document_id);
CREATE INDEX IF NOT EXISTS ix_workspace_task ON workspace(task_id);
CREATE INDEX IF NOT EXISTS ix_physical_file_ws_state ON physical_file(workspace_id, state);
CREATE INDEX IF NOT EXISTS ix_activity_task ON activity(task_id);
CREATE INDEX IF NOT EXISTS ix_result_task ON result(task_id);