-- The save a draft's content came from: the version it left and a digest of its key (draftSavedAs). A device whose
-- answer was lost reads there whether the version it sees is its own. A writer that does not know the column moves the
-- version, and the name ends. NULL: written before this column, or by a writer without a key.
ALTER TABLE "drafts" ADD COLUMN IF NOT EXISTS "saved_by" text;
