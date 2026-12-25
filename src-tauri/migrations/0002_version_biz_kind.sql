-- 0002 version 增加业务版本类型 biz_kind（初稿/修订稿/汇报稿/定稿/自定义；技术快照为 NULL）
ALTER TABLE version ADD COLUMN biz_kind TEXT;