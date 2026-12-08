-- Existing grants can publish once on the next consent request. The marker and its change
-- are committed together, so simultaneous requests still publish just one update.
ALTER TABLE "message_bodies" ADD COLUMN IF NOT EXISTS "remote_content_published" boolean NOT NULL DEFAULT false;
