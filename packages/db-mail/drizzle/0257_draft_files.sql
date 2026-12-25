-- 0257_draft_files — the files of a draft on a server, one row a file. The bytes are not here: they lie sealed in the file
-- store, in `pieces` objects under kept/<account_id>/<id>/, and `dek_enc` is the file's own key wrapped by the key ring.
--
-- `expires_at` is the one ending: seven days for an upload nobody finishes, ninety after the draft last changed, now when
-- the file is removed or its letter sent, discarded or erased. An ending empties `dek_enc` and `filename` and never deletes
-- the row: the row alone knows where the bytes lie, and the worker's clean-up takes both once it is past.
--
-- `received` counts the pieces stored so far; they arrive in order. `ready_at` is set with the last one.
--
-- LOCK-WAIT: a new table with no foreign key; no live table is locked.
-- DEPLOY ORDER: migration, then worker (its clean-up), then API. Nothing writes a row while OHMAIL_DRAFT_FILES is unset.
-- SWITCHING OFF: OHMAIL_DRAFT_FILES=closed takes no new file, and the apps go on sending, fetching and removing what is here. Unset it
-- only once the table is empty: the apps then read this server as one that keeps none.
-- ROLLBACK: set `closed`, end every row, wait for two of the worker's hourly clean-ups until the table is empty, unset the
-- variable, revert the code, DROP TABLE IF EXISTS "draft_files". Devices keep their own copies of what they attached.
--   UPDATE "draft_files" SET "expires_at" = now(), "dek_enc" = NULL, "dek_key_version" = NULL, "filename" = '' WHERE "expires_at" > now();
-- A release without this table's clean-up leaves the stored bytes behind.

CREATE TABLE IF NOT EXISTS "draft_files" (
  "account_id" uuid NOT NULL,
  "id" uuid NOT NULL,
  "draft_id" uuid NOT NULL,
  "filename" text NOT NULL,
  "content_type" text NOT NULL,
  "size_bytes" integer NOT NULL,
  "content_sha256" text NOT NULL,
  "pieces" integer NOT NULL,
  "received" integer DEFAULT 0 NOT NULL,
  "dek_enc" text,
  "dek_key_version" integer,
  "ready_at" timestamp with time zone,
  "expires_at" timestamp with time zone NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "draft_files_account_id_id_pk" PRIMARY KEY ("account_id", "id"),
  CONSTRAINT "draft_files_sha256_hex" CHECK ("content_sha256" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "draft_files_received_in_order" CHECK ("received" >= 0 AND "received" <= "pieces"),
  CONSTRAINT "draft_files_key_together" CHECK (("dek_enc" IS NULL) = ("dek_key_version" IS NULL))
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "draft_files_account_draft_idx" ON "draft_files" ("account_id", "draft_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "draft_files_expires_idx" ON "draft_files" ("expires_at");
