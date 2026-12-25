-- 0009 性能覆盖索引（NFR-02）：
-- list_files 的 PF_SELECT 含按 version.file_id 的相关子查询（原无索引→逐行扫描 version）；
-- list_files / list_versions 的过滤+排序覆盖索引，避免 filesort。
CREATE INDEX IF NOT EXISTS ix_version_file ON version(file_id);
CREATE INDEX IF NOT EXISTS ix_physical_file_ws_state_path ON physical_file(workspace_id, state, relative_path);
CREATE INDEX IF NOT EXISTS ix_version_document_created ON version(document_id, created_at, id);