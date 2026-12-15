ALTER TABLE "library_entity" ADD COLUMN "technical" JSONB NOT NULL DEFAULT '{}';

CREATE TABLE "deleted_project_file" (
  "oss_key" TEXT NOT NULL,
  "retry_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "deleted_project_file_pkey" PRIMARY KEY ("oss_key")
);

CREATE INDEX "deleted_project_file_retry_at_idx" ON "deleted_project_file"("retry_at");
