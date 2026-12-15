CREATE EXTENSION IF NOT EXISTS vector;

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "library_drama" (
    "id" BIGINT NOT NULL,
    "name" VARCHAR(255) NOT NULL,
    "remark" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "library_drama_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "library_drama_permission" (
    "drama_id" BIGINT NOT NULL,
    "user_id" VARCHAR(64) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "library_drama_permission_pkey" PRIMARY KEY ("drama_id","user_id")
);

-- CreateTable
CREATE TABLE "library_material" (
    "id" BIGINT NOT NULL,
    "drama_id" BIGINT NOT NULL,
    "uploaded_by" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "name" VARCHAR(255) NOT NULL,
    "file_name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "reference_use" INTEGER,
    "applicable_episodes" TEXT,
    "status" INTEGER NOT NULL DEFAULT 0,
    "sha256" CHAR(64),
    "oss_key" TEXT,
    "keyframes" JSONB NOT NULL DEFAULT '[]',
    "summary" TEXT,
    "expressive_meaning" TEXT,
    "tags" JSONB NOT NULL DEFAULT '[]',
    "subjects" JSONB NOT NULL DEFAULT '[]',
    "locations" JSONB NOT NULL DEFAULT '[]',
    "quality_issues" JSONB NOT NULL DEFAULT '[]',
    "usable_ranges" JSONB NOT NULL DEFAULT '[]',
    "technical" JSONB NOT NULL DEFAULT '{}',
    "remark" TEXT,
    "source_type" TEXT NOT NULL DEFAULT 'upload',
    "source_url" TEXT,
    "source_page_url" TEXT,
    "search_keyword" TEXT,
    "processing_status" TEXT NOT NULL DEFAULT 'pending',
    "content_hash" CHAR(64),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "library_material_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vector_record" (
    "material_id" BIGINT NOT NULL,
    "vector" vector(768) NOT NULL,
    "embedding_model" TEXT NOT NULL,
    "content_hash" CHAR(64) NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vector_record_pkey" PRIMARY KEY ("material_id")
);

-- CreateTable
CREATE TABLE "library_entity" (
    "id" BIGINT NOT NULL,
    "drama_id" BIGINT NOT NULL,
    "uploaded_by" TEXT NOT NULL,
    "name" VARCHAR(255) NOT NULL,
    "type" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "oss_key" TEXT NOT NULL,
    "file_name" TEXT NOT NULL,
    "material_ids" TEXT NOT NULL DEFAULT '',
    "tags" JSONB NOT NULL DEFAULT '[]',
    "applicable_episodes" TEXT NOT NULL DEFAULT '-1',
    "status" INTEGER NOT NULL DEFAULT 0,
    "remark" TEXT,
    "source_type" TEXT NOT NULL DEFAULT 'upload',
    "source_url" TEXT,
    "source_page_url" TEXT,
    "search_keyword" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "library_entity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "material_job" (
    "id" BIGINT NOT NULL,
    "drama_id" BIGINT NOT NULL,
    "user_id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "queue" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "context" JSONB NOT NULL,
    "oss_key" TEXT,
    "material_id" BIGINT,
    "worker_id" TEXT,
    "heartbeat_at" TIMESTAMPTZ(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "started_at" TIMESTAMPTZ(3),
    "finished_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "material_job_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "material_job_item" (
    "id" BIGINT NOT NULL,
    "job_id" BIGINT NOT NULL,
    "material_id" BIGINT,
    "entity_id" BIGINT,
    "original_path" TEXT NOT NULL,
    "stage" TEXT NOT NULL DEFAULT 'technical',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "error" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "material_job_item_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "material_model_call" (
    "id" BIGINT NOT NULL,
    "operation_key" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "username" TEXT,
    "client_id" TEXT,
    "drama_id" BIGINT,
    "job_id" BIGINT,
    "material_id" BIGINT,
    "status" TEXT NOT NULL DEFAULT 'running',
    "model" TEXT NOT NULL,
    "billing_name" TEXT NOT NULL,
    "result" JSONB,
    "input_tokens" INTEGER NOT NULL DEFAULT 0,
    "output_tokens" INTEGER NOT NULL DEFAULT 0,
    "cost_cny" DECIMAL(18,8) NOT NULL DEFAULT 0,
    "error" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "material_model_call_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "search_history" (
    "id" BIGINT NOT NULL,
    "user_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "query" TEXT NOT NULL,
    "keyword" TEXT NOT NULL,
    "results" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "search_history_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "library_drama_permission_user_id_idx" ON "library_drama_permission"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "library_material_oss_key_key" ON "library_material"("oss_key");

-- CreateIndex
CREATE INDEX "library_material_drama_id_status_kind_reference_use_idx" ON "library_material"("drama_id", "status", "kind", "reference_use");

-- CreateIndex
CREATE UNIQUE INDEX "library_material_drama_id_sha256_key" ON "library_material"("drama_id", "sha256");

-- CreateIndex
CREATE UNIQUE INDEX "library_entity_oss_key_key" ON "library_entity"("oss_key");

-- CreateIndex
CREATE INDEX "library_entity_drama_id_status_type_idx" ON "library_entity"("drama_id", "status", "type");

-- CreateIndex
CREATE INDEX "material_job_queue_status_created_at_idx" ON "material_job"("queue", "status", "created_at");

-- CreateIndex
CREATE INDEX "material_job_drama_id_id_idx" ON "material_job"("drama_id", "id");

-- CreateIndex
CREATE INDEX "material_job_item_material_id_idx" ON "material_job_item"("material_id");

-- CreateIndex
CREATE UNIQUE INDEX "material_job_item_job_id_original_path_key" ON "material_job_item"("job_id", "original_path");

-- CreateIndex
CREATE UNIQUE INDEX "material_model_call_operation_key_key" ON "material_model_call"("operation_key");

-- CreateIndex
CREATE INDEX "material_model_call_user_id_id_idx" ON "material_model_call"("user_id", "id");

-- CreateIndex
CREATE INDEX "search_history_user_id_id_idx" ON "search_history"("user_id", "id");

-- AddForeignKey
ALTER TABLE "library_drama_permission" ADD CONSTRAINT "library_drama_permission_drama_id_fkey" FOREIGN KEY ("drama_id") REFERENCES "library_drama"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "library_material" ADD CONSTRAINT "library_material_drama_id_fkey" FOREIGN KEY ("drama_id") REFERENCES "library_drama"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vector_record" ADD CONSTRAINT "vector_record_material_id_fkey" FOREIGN KEY ("material_id") REFERENCES "library_material"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "library_entity" ADD CONSTRAINT "library_entity_drama_id_fkey" FOREIGN KEY ("drama_id") REFERENCES "library_drama"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "material_job" ADD CONSTRAINT "material_job_drama_id_fkey" FOREIGN KEY ("drama_id") REFERENCES "library_drama"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "material_job_item" ADD CONSTRAINT "material_job_item_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "material_job"("id") ON DELETE CASCADE ON UPDATE CASCADE;

