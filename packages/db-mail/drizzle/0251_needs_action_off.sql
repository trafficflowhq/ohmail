-- The current Off operation and its prior watermarks, for a stamped Undo.
ALTER TABLE "account_settings" ADD COLUMN IF NOT EXISTS "needs_action_off" jsonb;
