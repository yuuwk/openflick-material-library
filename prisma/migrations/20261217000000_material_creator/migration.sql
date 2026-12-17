-- 创建者用户名是入库时的展示快照；uploaded_by 继续保存主站用户 ID。
-- 历史记录保持 NULL，由界面显示“未知用户”，避免把用户 ID 误当作用户名。
ALTER TABLE "library_material" ADD COLUMN "created_by" TEXT;
ALTER TABLE "library_entity" ADD COLUMN "created_by" TEXT;
ALTER TABLE "material_job" ADD COLUMN "created_by" TEXT;
