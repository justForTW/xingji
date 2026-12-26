-- 0010 生成副本标记：手动 generate_version_file 产生的副本登记为 generated_copy，
-- scan 只登记不自动版本化（覆盖任意手动标签，如 报告_V0.4.docx，不只 *_vN 命名）。
ALTER TABLE physical_file ADD COLUMN generated_copy INTEGER NOT NULL DEFAULT 0;