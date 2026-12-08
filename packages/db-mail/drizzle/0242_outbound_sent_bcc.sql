-- Preserve the sender-private blind audience when the finished draft is removed.
ALTER TABLE "outbound_sends" ADD COLUMN "sent_bcc" jsonb;
