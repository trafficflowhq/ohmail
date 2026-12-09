ALTER TABLE "mailboxes" ADD COLUMN IF NOT EXISTS "organizer_folder_block_since" timestamptz;
