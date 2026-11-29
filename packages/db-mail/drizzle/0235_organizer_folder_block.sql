ALTER TABLE "mailboxes" ADD COLUMN IF NOT EXISTS "organizer_folder_block_since" timestamptz;
--> statement-breakpoint
UPDATE "mailboxes" SET "organizer_folder_block_since" = coalesce("sync_blocked_since", now())
WHERE "sync_blocked_reason" = 'organizer_folders_unavailable' AND "organizer_folder_block_since" IS NULL;
