-- Backfill only legacy files with no document or recorded version.
ALTER TABLE physical_file ADD COLUMN snapshot_pending INTEGER NOT NULL DEFAULT 0;
UPDATE physical_file
SET snapshot_pending = 1
WHERE source = 'USER_CREATED' AND generated_copy = 0 AND hash IS NOT NULL
  AND (document_id IS NULL OR NOT EXISTS (
      SELECT 1 FROM version v WHERE v.document_id = physical_file.document_id
  ))
  AND NOT EXISTS (SELECT 1 FROM version v WHERE v.file_id = physical_file.id);
