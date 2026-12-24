-- Workspace notes and retrieval (ADR 0018). Additive only: one extension,
-- three new tables and one new enum type, plus two ai_usage_feature values and
-- one defaulted column on ai_messages.

CREATE EXTENSION IF NOT EXISTS vector;

-- CreateEnum
CREATE TYPE "note_ingest_status" AS ENUM ('pending', 'processing', 'succeeded', 'failed');

-- AlterEnum

ALTER TYPE "ai_usage_feature" ADD VALUE 'embedding_ingest';
ALTER TYPE "ai_usage_feature" ADD VALUE 'embedding_query';

-- AlterTable
ALTER TABLE "ai_messages" ADD COLUMN     "used_notes" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "notes" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "organization_id" UUID NOT NULL,
    "author_id" UUID,
    "title" VARCHAR(200) NOT NULL,
    "body" TEXT NOT NULL,
    "content_hash" CHAR(64) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "note_chunks" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "organization_id" UUID NOT NULL,
    "note_id" UUID NOT NULL,
    "chunk_index" INTEGER NOT NULL,
    "content" TEXT NOT NULL,
    "embedding" vector(768) NOT NULL,
    "embedding_model" VARCHAR(100) NOT NULL,
    "content_hash" CHAR(64) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "note_chunks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "note_ingest_jobs" (
    "note_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "status" "note_ingest_status" NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" VARCHAR(200),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "note_ingest_jobs_pkey" PRIMARY KEY ("note_id")
);

-- CreateIndex
CREATE INDEX "notes_organization_id_updated_at_id_idx" ON "notes"("organization_id", "updated_at", "id");

-- CreateIndex
CREATE INDEX "notes_author_id_idx" ON "notes"("author_id");

-- CreateIndex
CREATE UNIQUE INDEX "notes_id_organization_id_key" ON "notes"("id", "organization_id");

-- CreateIndex
CREATE INDEX "note_chunks_organization_id_idx" ON "note_chunks"("organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "note_chunks_note_id_chunk_index_key" ON "note_chunks"("note_id", "chunk_index");

-- CreateIndex
CREATE INDEX "note_ingest_jobs_status_idx" ON "note_ingest_jobs"("status");

-- CreateIndex
CREATE UNIQUE INDEX "note_ingest_jobs_note_id_organization_id_key" ON "note_ingest_jobs"("note_id", "organization_id");

-- AddForeignKey
ALTER TABLE "notes" ADD CONSTRAINT "notes_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notes" ADD CONSTRAINT "notes_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "note_chunks" ADD CONSTRAINT "note_chunks_note_id_organization_id_fkey" FOREIGN KEY ("note_id", "organization_id") REFERENCES "notes"("id", "organization_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "note_ingest_jobs" ADD CONSTRAINT "note_ingest_jobs_note_id_organization_id_fkey" FOREIGN KEY ("note_id", "organization_id") REFERENCES "notes"("id", "organization_id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Data integrity checks. The application limits are lower; these only stop
-- impossible rows.
ALTER TABLE "notes" ADD CONSTRAINT "notes_title_check" CHECK (BTRIM("title") <> '');

ALTER TABLE "notes" ADD CONSTRAINT "notes_body_check" CHECK (
    BTRIM("body") <> '' AND CHAR_LENGTH("body") <= 20000
);

ALTER TABLE "note_chunks" ADD CONSTRAINT "note_chunks_content_check" CHECK (
    BTRIM("content") <> '' AND "chunk_index" >= 0
);

ALTER TABLE "note_ingest_jobs" ADD CONSTRAINT "note_ingest_jobs_attempts_check" CHECK ("attempts" >= 0);
