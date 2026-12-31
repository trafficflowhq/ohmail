-- The clock an appointment was made on, behind the appointment's own key: the time zone and the language its reader had, a
-- line each, so that the date of the letter it quotes reads as it did on screen, however late it leaves. NULL where none
-- was stated: the date is written in UTC, as before. An API or worker that does not know the column writes and reads none.
ALTER TABLE "drafts" ADD COLUMN IF NOT EXISTS "send_clock" text;
