ALTER TABLE "mailboxes" ADD COLUMN "organizer_folder_block_since" integer;
--> statement-breakpoint
UPDATE "mailboxes" SET "organizer_folder_block_since" = coalesce("sync_blocked_since", CAST(unixepoch('subsec') * 1000 AS INTEGER))
WHERE "sync_blocked_reason" = 'organizer_folders_unavailable';
