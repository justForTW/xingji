-- 0011 物理文件来源（provenance）：
--   USER_CREATED     用户新建/放入工作目录的文件（默认值，迁移前既有数据亦归此类）
--   USER_IMPORTED    用户导入的文件（预留）
--   USER_SAVE_AS     版本恢复「另存为」新写出的恢复副本
--   SYSTEM_GENERATED generate_version_file 生成的版本副本（同时 generated_copy=1，scan 跳过自动版本化）
--   RESTORED         被版本恢复「覆盖」的既有工作文件
-- 说明：scan 是否跳过自动版本化以 physical_file.generated_copy 标记为准，不再按文件名 *_vN 猜测；
-- 本迁移只新增来源列并回填既有生成副本，不改动任何既有行的 hash/version 数据。
ALTER TABLE physical_file ADD COLUMN source TEXT NOT NULL DEFAULT 'USER_CREATED';
UPDATE physical_file SET source = 'SYSTEM_GENERATED' WHERE generated_copy <> 0;
