-- 0257_draft_files — the pg twin's table: the files of a draft. Integer epoch ms for the instants; no foreign key.

CREATE TABLE IF NOT EXISTS "draft_files" (
  "account_id" text NOT NULL,
  "id" text NOT NULL,
  "draft_id" text NOT NULL,
  "filename" text NOT NULL,
  "content_type" text NOT NULL,
  "size_bytes" integer NOT NULL,
  "content_sha256" text NOT NULL,
  "pieces" integer NOT NULL,
  "received" integer NOT NULL DEFAULT 0,
  "dek_enc" text,
  "dek_key_version" integer,
  "ready_at" integer,
  "expires_at" integer NOT NULL,
  "created_at" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
  CONSTRAINT "draft_files_account_id_id_pk" PRIMARY KEY ("account_id", "id"),
  CONSTRAINT "draft_files_sha256_hex" CHECK (length("content_sha256") = 64 AND "content_sha256" NOT GLOB '*[^0-9a-f]*'),
  CONSTRAINT "draft_files_received_in_order" CHECK ("received" >= 0 AND "received" <= "pieces"),
  CONSTRAINT "draft_files_key_together" CHECK (("dek_enc" IS NULL) = ("dek_key_version" IS NULL))
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "draft_files_account_draft_idx" ON "draft_files" ("account_id", "draft_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "draft_files_expires_idx" ON "draft_files" ("expires_at");
