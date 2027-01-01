/**
 * The sqlite journal, inlined: a device bundler resolves imports, not
 * directory listings, so a migrator reading `.sql` files off disk would pass
 * every test and find nothing on a phone. These are the same files as
 * `drizzle-sqlite/`, compiled into this module.
 *
 * Generated, never edited: `sqlite-journal-inlined.test.ts` compares this
 * module with the directory byte for byte, in order. Regenerate with
 * `node scripts/gen-sqlite-journal.mjs` after touching the directory.
 */

/** One journal entry: the file it came from and the statements it applies, in order. */
export interface SqliteJournalEntry {
  readonly name: string;
  readonly statements: readonly string[];
}

export const SQLITE_JOURNAL: readonly SqliteJournalEntry[] = [
  {
    "name": "0001_baseline.sql",
    "statements": [
      "CREATE TABLE \"account_settings\" (\n  \"account_id\" text PRIMARY KEY NOT NULL,\n  \"dormancy_days\" integer,\n  \"seed_confirmed_at\" integer,\n  \"seed_confirmed_count\" integer NOT NULL DEFAULT 0,\n  \"seed_declined_count\" integer NOT NULL DEFAULT 0,\n  \"screening_reset_at\" integer,\n  \"auto_suggest_at\" integer,\n  \"ohbox_policy\" text,\n  \"ohbox_bar\" text,\n  \"ohbox_tidy_requested_at\" integer,\n  \"ohbox_tidy_done_at\" integer,\n  \"ohbox_tidy_cursor\" text,\n  \"screener_auto_apply_at\" integer,\n  \"folders_enabled_at\" integer,\n  \"screening_baseline_at\" integer,\n  \"block_remote_images_at\" integer,\n  \"load_tracking_pixels_at\" integer,\n  \"block_auto_unsubscribe_at\" integer,\n  \"locale\" text,\n  \"theme_face\" text,\n  \"onboarding_completed_at\" integer,\n  \"screening_scope\" text NOT NULL DEFAULT 'window',\n  \"created_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  \"updated_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))\n);",
      "CREATE TABLE \"account_storage\" (\n  \"account_id\" text PRIMARY KEY NOT NULL,\n  \"bytes\" integer NOT NULL DEFAULT 0,\n  \"updated_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  CONSTRAINT \"account_storage_bytes_nonneg\" CHECK (\"bytes\" >= 0)\n);",
      "CREATE TABLE \"account_sync_state\" (\n  \"account_id\" text PRIMARY KEY NOT NULL,\n  \"next_seq\" integer NOT NULL DEFAULT 0\n);",
      "CREATE TABLE \"accounts\" (\n  \"id\" text PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||\n  substr(lower(hex(randomblob(2))), 2) || '-' ||\n  substr('89ab', 1 + (abs(random()) % 4), 1) ||\n  substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),\n  \"name\" text NOT NULL DEFAULT '',\n  \"ai_enabled\" integer NOT NULL DEFAULT true,\n  \"ai_answered_at\" integer,\n  \"erased_at\" integer,\n  \"created_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))\n);",
      "CREATE TABLE \"approvals\" (\n  \"id\" text PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||\n  substr(lower(hex(randomblob(2))), 2) || '-' ||\n  substr('89ab', 1 + (abs(random()) % 4), 1) ||\n  substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),\n  \"account_id\" text NOT NULL,\n  \"kind\" text NOT NULL,\n  \"message_id\" text,\n  \"routing_decision_id\" text,\n  \"action\" text NOT NULL,\n  \"summary\" text NOT NULL DEFAULT '',\n  \"payload\" text,\n  \"confidence\" real,\n  \"status\" text NOT NULL DEFAULT 'pending',\n  \"expires_at\" integer,\n  \"created_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  \"updated_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))\n);",
      "CREATE TABLE \"attachments\" (\n  \"id\" text PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||\n  substr(lower(hex(randomblob(2))), 2) || '-' ||\n  substr('89ab', 1 + (abs(random()) % 4), 1) ||\n  substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),\n  \"account_id\" text NOT NULL,\n  \"message_id\" text NOT NULL,\n  \"filename\" text,\n  \"content_type\" text NOT NULL,\n  \"size_bytes\" integer NOT NULL DEFAULT 0,\n  \"part_id\" text,\n  \"content_id\" text,\n  \"inline\" integer NOT NULL DEFAULT false,\n  \"content_sha256\" text,\n  \"created_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  FOREIGN KEY (\"message_id\") REFERENCES \"messages\"(\"id\")\n);",
      "CREATE TABLE \"audit_log\" (\n  \"id\" text PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||\n  substr(lower(hex(randomblob(2))), 2) || '-' ||\n  substr('89ab', 1 + (abs(random()) % 4), 1) ||\n  substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),\n  \"account_id\" text NOT NULL,\n  \"action\" text NOT NULL,\n  \"payload\" text,\n  \"inverse\" text,\n  \"created_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))\n);",
      "CREATE TABLE \"away_replies\" (\n  \"id\" text PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||\n  substr(lower(hex(randomblob(2))), 2) || '-' ||\n  substr('89ab', 1 + (abs(random()) % 4), 1) ||\n  substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),\n  \"account_id\" text NOT NULL,\n  \"mailbox_id\" text NOT NULL,\n  \"message_id\" text NOT NULL,\n  \"sender\" text NOT NULL,\n  \"outcome\" text NOT NULL,\n  \"reason\" text,\n  \"text_hash\" text,\n  \"minted_message_id\" text,\n  \"decided_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  \"sent_at\" integer\n);",
      "CREATE TABLE \"away_responder_sent\" (\n  \"id\" text PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||\n  substr(lower(hex(randomblob(2))), 2) || '-' ||\n  substr('89ab', 1 + (abs(random()) % 4), 1) ||\n  substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),\n  \"account_id\" text NOT NULL,\n  \"sender\" text NOT NULL,\n  \"responder_updated_at\" integer NOT NULL,\n  \"message_id\" text,\n  \"minted_message_id\" text,\n  \"sent_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))\n);",
      "CREATE TABLE \"away_responders\" (\n  \"id\" text PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||\n  substr(lower(hex(randomblob(2))), 2) || '-' ||\n  substr('89ab', 1 + (abs(random()) % 4), 1) ||\n  substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),\n  \"account_id\" text NOT NULL,\n  \"enabled\" integer NOT NULL DEFAULT false,\n  \"subject\" text,\n  \"body\" text,\n  \"starts_at\" integer,\n  \"ends_at\" integer,\n  \"audience\" text NOT NULL DEFAULT 'screened_in',\n  \"throttle\" text NOT NULL DEFAULT 'per_day',\n  \"enabled_at\" integer,\n  \"updated_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  CONSTRAINT \"away_responders_account_id_unique\" UNIQUE (\"account_id\")\n);",
      "CREATE TABLE \"away_sender_state\" (\n  \"account_id\" text NOT NULL,\n  \"sender\" text NOT NULL,\n  \"last_replied_at\" integer NOT NULL,\n  \"last_text_hash\" text NOT NULL,\n  CONSTRAINT \"away_sender_state_account_id_sender_pk\" PRIMARY KEY (\"account_id\", \"sender\")\n);",
      "CREATE TABLE \"change_log\" (\n  \"account_id\" text NOT NULL,\n  \"seq\" integer NOT NULL,\n  \"entity_type\" text NOT NULL,\n  \"entity_id\" text NOT NULL,\n  \"op\" text NOT NULL,\n  \"meta\" text,\n  \"created_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  CONSTRAINT \"change_log_account_id_seq_pk\" PRIMARY KEY (\"account_id\", \"seq\")\n);",
      "CREATE TABLE \"contact_notes\" (\n  \"id\" text PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||\n  substr(lower(hex(randomblob(2))), 2) || '-' ||\n  substr('89ab', 1 + (abs(random()) % 4), 1) ||\n  substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),\n  \"account_id\" text NOT NULL,\n  \"contact_id\" text NOT NULL,\n  \"body\" text NOT NULL,\n  \"created_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  \"updated_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  FOREIGN KEY (\"contact_id\") REFERENCES \"contacts\"(\"id\")\n);",
      "CREATE TABLE \"contacts\" (\n  \"id\" text PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||\n  substr(lower(hex(randomblob(2))), 2) || '-' ||\n  substr('89ab', 1 + (abs(random()) % 4), 1) ||\n  substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),\n  \"account_id\" text NOT NULL,\n  \"address\" text NOT NULL,\n  \"name\" text,\n  \"created_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  CONSTRAINT \"contacts_account_id_address_unique\" UNIQUE (\"account_id\", \"address\")\n);",
      "CREATE TABLE \"devices\" (\n  \"id\" text PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||\n  substr(lower(hex(randomblob(2))), 2) || '-' ||\n  substr('89ab', 1 + (abs(random()) % 4), 1) ||\n  substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),\n  \"account_id\" text NOT NULL,\n  \"user_id\" text NOT NULL,\n  \"kind\" text NOT NULL,\n  \"label\" text NOT NULL DEFAULT '',\n  \"ip\" text NOT NULL DEFAULT '',\n  \"created_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  \"last_seen_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  \"last_synced_at\" integer,\n  FOREIGN KEY (\"user_id\") REFERENCES \"users\"(\"id\")\n);",
      "CREATE TABLE \"drafts\" (\n  \"id\" text PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||\n  substr(lower(hex(randomblob(2))), 2) || '-' ||\n  substr('89ab', 1 + (abs(random()) % 4), 1) ||\n  substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),\n  \"account_id\" text NOT NULL,\n  \"mailbox_id\" text NOT NULL,\n  \"thread_id\" text,\n  \"in_reply_to_message_id\" text,\n  \"subject\" text NOT NULL DEFAULT '',\n  \"body\" text NOT NULL DEFAULT '',\n  \"html\" text,\n  \"to\" text NOT NULL DEFAULT '[]',\n  \"cc\" text NOT NULL DEFAULT '[]',\n  \"bcc\" text NOT NULL DEFAULT '[]',\n  \"rationale\" text,\n  \"status\" text NOT NULL DEFAULT 'draft',\n  \"workflow_dedup_key\" text,\n  \"send_at\" integer,\n  \"send_key\" text,\n  \"send_error\" text,\n  \"created_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  \"updated_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  CONSTRAINT \"drafts_workflow_dedup_key_unique\" UNIQUE (\"workflow_dedup_key\"),\n  FOREIGN KEY (\"mailbox_id\") REFERENCES \"mailboxes\"(\"id\"),\n  FOREIGN KEY (\"thread_id\") REFERENCES \"threads\"(\"id\"),\n  FOREIGN KEY (\"in_reply_to_message_id\") REFERENCES \"messages\"(\"id\")\n);",
      "CREATE TABLE \"flag_state\" (\n  \"id\" text PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||\n  substr(lower(hex(randomblob(2))), 2) || '-' ||\n  substr('89ab', 1 + (abs(random()) % 4), 1) ||\n  substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),\n  \"message_id\" text NOT NULL,\n  \"desired_seen\" integer NOT NULL,\n  \"observed_seen\" integer NOT NULL,\n  \"last_set_by\" text NOT NULL,\n  \"reconcile_status\" text NOT NULL DEFAULT 'pending',\n  \"conflict\" integer NOT NULL DEFAULT false,\n  \"updated_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  \"attempts\" integer NOT NULL DEFAULT 0,\n  \"next_attempt_at\" integer,\n  CONSTRAINT \"flag_state_message_id_unique\" UNIQUE (\"message_id\"),\n  FOREIGN KEY (\"message_id\") REFERENCES \"messages\"(\"id\")\n);",
      "CREATE TABLE \"folder_ops\" (\n  \"id\" text PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||\n  substr(lower(hex(randomblob(2))), 2) || '-' ||\n  substr('89ab', 1 + (abs(random()) % 4), 1) ||\n  substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),\n  \"account_id\" text NOT NULL,\n  \"mailbox_id\" text NOT NULL,\n  \"folder_id\" text NOT NULL,\n  \"op\" text NOT NULL,\n  \"to_folder\" text,\n  \"status\" text NOT NULL DEFAULT 'pending',\n  \"error\" text,\n  \"attempts\" integer NOT NULL DEFAULT 0,\n  \"requested_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  \"updated_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  CONSTRAINT \"folder_ops_folder_id_unique\" UNIQUE (\"folder_id\"),\n  FOREIGN KEY (\"mailbox_id\") REFERENCES \"mailboxes\"(\"id\"),\n  FOREIGN KEY (\"folder_id\") REFERENCES \"mailbox_folders\"(\"id\") ON DELETE cascade\n);",
      "CREATE TABLE \"folder_state\" (\n  \"id\" text PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||\n  substr(lower(hex(randomblob(2))), 2) || '-' ||\n  substr('89ab', 1 + (abs(random()) % 4), 1) ||\n  substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),\n  \"message_id\" text NOT NULL,\n  \"desired_folder\" text NOT NULL,\n  \"observed_folder\" text NOT NULL,\n  \"last_set_by\" text NOT NULL,\n  \"reconcile_status\" text NOT NULL DEFAULT 'pending',\n  \"conflict\" integer NOT NULL DEFAULT false,\n  \"updated_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  \"attempts\" integer NOT NULL DEFAULT 0,\n  \"next_attempt_at\" integer,\n  CONSTRAINT \"folder_state_message_id_unique\" UNIQUE (\"message_id\"),\n  FOREIGN KEY (\"message_id\") REFERENCES \"messages\"(\"id\")\n);",
      "CREATE TABLE \"graduations\" (\n  \"id\" text PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||\n  substr(lower(hex(randomblob(2))), 2) || '-' ||\n  substr('89ab', 1 + (abs(random()) % 4), 1) ||\n  substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),\n  \"account_id\" text NOT NULL,\n  \"pattern_key\" text NOT NULL,\n  \"action\" text NOT NULL DEFAULT 'route',\n  \"positives\" integer NOT NULL DEFAULT 0,\n  \"negatives\" integer NOT NULL DEFAULT 0,\n  \"graduated\" integer NOT NULL DEFAULT false,\n  \"graduated_at\" integer,\n  \"updated_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  CONSTRAINT \"graduations_account_id_pattern_key_action_unique\" UNIQUE (\"account_id\", \"pattern_key\", \"action\")\n);",
      "CREATE TABLE \"idempotency_keys\" (\n  \"account_id\" text NOT NULL,\n  \"key\" text NOT NULL,\n  \"request_hash\" text NOT NULL,\n  \"response_status\" integer NOT NULL,\n  \"response_json\" text NOT NULL,\n  \"seq\" integer,\n  \"expires_at\" integer NOT NULL,\n  \"created_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  CONSTRAINT \"idempotency_keys_account_id_key_pk\" PRIMARY KEY (\"account_id\", \"key\")\n);",
      "CREATE TABLE \"kb_entries\" (\n  \"id\" text PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||\n  substr(lower(hex(randomblob(2))), 2) || '-' ||\n  substr('89ab', 1 + (abs(random()) % 4), 1) ||\n  substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),\n  \"account_id\" text NOT NULL,\n  \"title\" text NOT NULL,\n  \"content\" text NOT NULL,\n  \"tags\" text NOT NULL DEFAULT '[]',\n  \"workflow_dedup_key\" text,\n  \"created_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  \"updated_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  CONSTRAINT \"kb_entries_workflow_dedup_key_unique\" UNIQUE (\"workflow_dedup_key\")\n);",
      "CREATE TABLE \"learning_signals\" (\n  \"id\" text PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||\n  substr(lower(hex(randomblob(2))), 2) || '-' ||\n  substr('89ab', 1 + (abs(random()) % 4), 1) ||\n  substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),\n  \"account_id\" text NOT NULL,\n  \"triggering_action_id\" text NOT NULL,\n  \"kind\" text NOT NULL,\n  \"sender_address\" text,\n  \"sender_domain\" text,\n  \"destination\" text,\n  \"label\" text NOT NULL,\n  \"created_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  CONSTRAINT \"learning_signals_account_id_triggering_action_id_unique\" UNIQUE (\"account_id\", \"triggering_action_id\")\n);",
      "CREATE TABLE \"mailbox_credentials\" (\n  \"mailbox_id\" text NOT NULL,\n  \"transport\" text NOT NULL,\n  \"secret_enc\" text NOT NULL,\n  \"key_version\" integer NOT NULL,\n  \"meta\" text,\n  \"updated_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  CONSTRAINT \"mailbox_credentials_mailbox_id_transport_pk\" PRIMARY KEY (\"mailbox_id\", \"transport\"),\n  FOREIGN KEY (\"mailbox_id\") REFERENCES \"mailboxes\"(\"id\")\n);",
      "CREATE TABLE \"mailbox_folders\" (\n  \"id\" text PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||\n  substr(lower(hex(randomblob(2))), 2) || '-' ||\n  substr('89ab', 1 + (abs(random()) % 4), 1) ||\n  substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),\n  \"mailbox_id\" text NOT NULL,\n  \"folder\" text NOT NULL,\n  \"uidvalidity\" integer,\n  \"uidnext\" integer,\n  \"highestmodseq\" integer,\n  \"delta_token\" text,\n  \"server_exists\" integer,\n  \"updated_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  CONSTRAINT \"mailbox_folders_mailbox_id_folder_unique\" UNIQUE (\"mailbox_id\", \"folder\"),\n  FOREIGN KEY (\"mailbox_id\") REFERENCES \"mailboxes\"(\"id\")\n);",
      "CREATE TABLE \"mailboxes\" (\n  \"id\" text PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||\n  substr(lower(hex(randomblob(2))), 2) || '-' ||\n  substr('89ab', 1 + (abs(random()) % 4), 1) ||\n  substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),\n  \"account_id\" text NOT NULL,\n  \"provider\" text NOT NULL,\n  \"address\" text NOT NULL,\n  \"created_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  \"display_name\" text,\n  \"status\" text NOT NULL DEFAULT 'connected',\n  \"last_sync_at\" integer,\n  \"auth_kind\" text NOT NULL DEFAULT 'password',\n  \"error_code\" text,\n  \"error_detail\" text,\n  \"failed_at\" integer,\n  \"retry_count\" integer NOT NULL DEFAULT 0,\n  \"retry_after\" integer,\n  \"kickstart_at\" integer,\n  \"disabled_reason\" text,\n  \"takeover_authorized_at\" integer,\n  \"takeover_intent\" text NOT NULL DEFAULT 'join',\n  \"organizer_role\" text NOT NULL DEFAULT 'organizer',\n  \"organized_by_kind\" text,\n  \"organized_by_name\" text,\n  \"organized_by_install_id\" text,\n  \"organized_since\" integer,\n  \"organizer_state\" text,\n  \"organized_by_capabilities\" text,\n  \"organize_consented_at\" integer,\n  \"organizer_event_at\" integer,\n  \"organizer_event_seen_at\" integer,\n  \"release_requested_at\" integer,\n  \"organizer_released_at\" integer,\n  \"junk_folder\" text,\n  \"trash_folder\" text,\n  \"folders_disabled_at\" integer,\n  \"signature\" text,\n  \"junk_sweep_requested_at\" integer,\n  \"inbound_quiet_since\" integer,\n  \"inbound_quiet_dismissed_at\" integer,\n  \"sync_blocked_reason\" text,\n  \"sync_blocked_since\" integer,\n  \"sync_requested_at\" integer,\n  \"smtp_max_size_bytes\" integer,\n  \"smtp_size_probed_at\" integer,\n  \"smtp_size_probe_code\" text,\n  \"sensitive_rescreen_at\" integer,\n  \"sensitive_rescreen_cursor\" text,\n  \"sensitive_rescreen_started_at\" integer,\n  \"sensitive_fp_backfill_at\" integer,\n  \"initial_import_completed_at\" integer,\n  CONSTRAINT \"mailboxes_organizer_role_closed\" CHECK (\"organizer_role\" in ('organizer', 'reader')),\n  CONSTRAINT \"mailboxes_organizer_state_closed\" CHECK (\"organizer_state\" is null or \"organizer_state\" in ('held', 'stopped')),\n  CONSTRAINT \"mailboxes_takeover_intent_closed\" CHECK (\"takeover_intent\" in ('join', 'takeover'))\n);",
      "CREATE TABLE \"message_bodies\" (\n  \"id\" text PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||\n  substr(lower(hex(randomblob(2))), 2) || '-' ||\n  substr('89ab', 1 + (abs(random()) % 4), 1) ||\n  substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),\n  \"message_id\" text NOT NULL,\n  \"text\" text NOT NULL DEFAULT '',\n  \"html\" text,\n  \"headers\" text NOT NULL DEFAULT '{}',\n  \"loaded_remote_content\" integer NOT NULL DEFAULT false,\n  \"withheld_reason\" text,\n  CONSTRAINT \"message_bodies_message_id_unique\" UNIQUE (\"message_id\"),\n  CONSTRAINT \"message_bodies_html_cap\" CHECK (octet_length(\"html\") <= 262144),\n  FOREIGN KEY (\"message_id\") REFERENCES \"messages\"(\"id\")\n);",
      "CREATE TABLE \"message_failures\" (\n  \"id\" text PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||\n  substr(lower(hex(randomblob(2))), 2) || '-' ||\n  substr('89ab', 1 + (abs(random()) % 4), 1) ||\n  substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),\n  \"account_id\" text NOT NULL,\n  \"mailbox_id\" text NOT NULL,\n  \"folder\" text NOT NULL,\n  \"uidvalidity\" integer NOT NULL,\n  \"uid\" integer NOT NULL,\n  \"code\" text NOT NULL,\n  \"attempts\" integer NOT NULL DEFAULT 0,\n  \"attempted_version\" text,\n  \"first_failed_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  \"last_failed_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  \"next_attempt_at\" integer,\n  \"resolved_at\" integer,\n  CONSTRAINT \"message_failures_locator_uq\" UNIQUE (\"mailbox_id\", \"folder\", \"uidvalidity\", \"uid\"),\n  FOREIGN KEY (\"mailbox_id\") REFERENCES \"mailboxes\"(\"id\")\n);",
      "CREATE TABLE \"message_instances\" (\n  \"id\" text PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||\n  substr(lower(hex(randomblob(2))), 2) || '-' ||\n  substr('89ab', 1 + (abs(random()) % 4), 1) ||\n  substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),\n  \"account_id\" text NOT NULL,\n  \"mailbox_id\" text NOT NULL,\n  \"message_id\" text NOT NULL,\n  \"folder\" text NOT NULL,\n  \"uidvalidity\" integer NOT NULL,\n  \"uid\" integer NOT NULL,\n  \"is_primary\" integer NOT NULL DEFAULT false,\n  \"first_seen_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  \"last_seen_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  CONSTRAINT \"message_instances_locator_uq\" UNIQUE (\"mailbox_id\", \"folder\", \"uidvalidity\", \"uid\"),\n  FOREIGN KEY (\"mailbox_id\") REFERENCES \"mailboxes\"(\"id\"),\n  FOREIGN KEY (\"message_id\") REFERENCES \"messages\"(\"id\")\n);",
      "CREATE TABLE \"message_states\" (\n  \"id\" text PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||\n  substr(lower(hex(randomblob(2))), 2) || '-' ||\n  substr('89ab', 1 + (abs(random()) % 4), 1) ||\n  substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),\n  \"account_id\" text NOT NULL,\n  \"message_id\" text NOT NULL,\n  \"state\" text NOT NULL DEFAULT 'none',\n  \"bubble_up_at\" integer,\n  \"set_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  \"updated_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  CONSTRAINT \"message_states_message_id_unique\" UNIQUE (\"message_id\"),\n  FOREIGN KEY (\"message_id\") REFERENCES \"messages\"(\"id\")\n);",
      "CREATE TABLE \"message_tags\" (\n  \"account_id\" text NOT NULL,\n  \"message_id\" text NOT NULL,\n  \"tag_id\" text NOT NULL,\n  \"created_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  CONSTRAINT \"message_tags_message_id_tag_id_pk\" PRIMARY KEY (\"message_id\", \"tag_id\"),\n  FOREIGN KEY (\"message_id\") REFERENCES \"messages\"(\"id\"),\n  FOREIGN KEY (\"tag_id\") REFERENCES \"tags\"(\"id\")\n);",
      "CREATE TABLE \"messages\" (\n  \"id\" text PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||\n  substr(lower(hex(randomblob(2))), 2) || '-' ||\n  substr('89ab', 1 + (abs(random()) % 4), 1) ||\n  substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),\n  \"account_id\" text NOT NULL,\n  \"mailbox_id\" text NOT NULL,\n  \"message_id_header\" text,\n  \"body_hash\" text NOT NULL,\n  \"dedup_key\" text NOT NULL,\n  \"subject\" text NOT NULL DEFAULT '',\n  \"from_address\" text NOT NULL DEFAULT '',\n  \"from_name\" text,\n  \"date\" integer,\n  \"native_locator\" text,\n  \"no_ai\" integer NOT NULL DEFAULT false,\n  \"no_forward\" integer NOT NULL DEFAULT false,\n  \"no_kb\" integer NOT NULL DEFAULT false,\n  \"priority\" integer NOT NULL DEFAULT false,\n  \"created_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  \"thread_id\" text,\n  \"unread\" integer NOT NULL DEFAULT true,\n  \"last_read_at\" integer,\n  \"deleted_at\" integer,\n  \"snippet\" text NOT NULL DEFAULT '',\n  \"to_addresses\" text NOT NULL DEFAULT '[]',\n  \"cc_addresses\" text NOT NULL DEFAULT '[]',\n  \"has_attachments\" integer NOT NULL DEFAULT false,\n  \"attachment_count\" integer NOT NULL DEFAULT 0,\n  \"sensitivity_category\" text,\n  \"auth_verdict\" text,\n  \"updated_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  CONSTRAINT \"messages_mailbox_id_dedup_key_unique\" UNIQUE (\"mailbox_id\", \"dedup_key\"),\n  FOREIGN KEY (\"mailbox_id\") REFERENCES \"mailboxes\"(\"id\"),\n  FOREIGN KEY (\"thread_id\") REFERENCES \"threads\"(\"id\")\n);",
      "CREATE TABLE \"notify_rules\" (\n  \"id\" text PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||\n  substr(lower(hex(randomblob(2))), 2) || '-' ||\n  substr('89ab', 1 + (abs(random()) % 4), 1) ||\n  substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),\n  \"account_id\" text NOT NULL,\n  \"target\" text NOT NULL,\n  \"kind\" text NOT NULL DEFAULT 'sender',\n  \"created_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))\n);",
      "CREATE TABLE \"organizer_requests\" (\n  \"id\" text PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||\n  substr(lower(hex(randomblob(2))), 2) || '-' ||\n  substr('89ab', 1 + (abs(random()) % 4), 1) ||\n  substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),\n  \"account_id\" text NOT NULL,\n  \"mailbox_id\" text NOT NULL,\n  \"kind\" text NOT NULL,\n  \"payload\" text NOT NULL,\n  \"decided_at\" integer NOT NULL,\n  \"state\" text NOT NULL DEFAULT 'pending',\n  \"sent_at\" integer,\n  \"resolved_at\" integer,\n  \"refused_reason\" text,\n  \"created_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))\n);",
      "CREATE TABLE \"outbound_sends\" (\n  \"id\" text PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||\n  substr(lower(hex(randomblob(2))), 2) || '-' ||\n  substr('89ab', 1 + (abs(random()) % 4), 1) ||\n  substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),\n  \"account_id\" text NOT NULL,\n  \"idempotency_key\" text NOT NULL,\n  \"draft_id\" text NOT NULL,\n  \"minted_message_id\" text NOT NULL,\n  \"provider_message_id\" text,\n  \"status\" text NOT NULL DEFAULT 'pending',\n  \"sent_at\" integer,\n  \"created_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  CONSTRAINT \"outbound_sends_account_id_idempotency_key_unique\" UNIQUE (\"account_id\", \"idempotency_key\"),\n  FOREIGN KEY (\"draft_id\") REFERENCES \"drafts\"(\"id\")\n);",
      "CREATE TABLE \"pairing_tokens\" (\n  \"id\" text PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||\n  substr(lower(hex(randomblob(2))), 2) || '-' ||\n  substr('89ab', 1 + (abs(random()) % 4), 1) ||\n  substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),\n  \"created_by_user_id\" text,\n  \"grant\" text NOT NULL,\n  \"token_hash\" text NOT NULL,\n  \"label\" text NOT NULL DEFAULT '',\n  \"expires_at\" integer NOT NULL,\n  \"consumed_at\" integer,\n  \"revoked_at\" integer,\n  \"created_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  CONSTRAINT \"pairing_tokens_token_hash_unique\" UNIQUE (\"token_hash\"),\n  FOREIGN KEY (\"created_by_user_id\") REFERENCES \"users\"(\"id\")\n);",
      "CREATE TABLE \"refresh_tokens\" (\n  \"id\" text PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||\n  substr(lower(hex(randomblob(2))), 2) || '-' ||\n  substr('89ab', 1 + (abs(random()) % 4), 1) ||\n  substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),\n  \"account_id\" text NOT NULL,\n  \"user_id\" text NOT NULL,\n  \"session_id\" text NOT NULL,\n  \"family_id\" text NOT NULL,\n  \"token_hash\" text NOT NULL,\n  \"expires_at\" integer NOT NULL,\n  \"consumed_at\" integer,\n  \"revoked_at\" integer,\n  \"created_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  CONSTRAINT \"refresh_tokens_token_hash_unique\" UNIQUE (\"token_hash\"),\n  FOREIGN KEY (\"user_id\") REFERENCES \"users\"(\"id\"),\n  FOREIGN KEY (\"session_id\") REFERENCES \"sessions\"(\"id\")\n);",
      "CREATE TABLE \"routing_decisions\" (\n  \"id\" text PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||\n  substr(lower(hex(randomblob(2))), 2) || '-' ||\n  substr('89ab', 1 + (abs(random()) % 4), 1) ||\n  substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),\n  \"account_id\" text NOT NULL,\n  \"message_id\" text NOT NULL,\n  \"input_provenance\" text NOT NULL,\n  \"matched_rule_id\" text,\n  \"destination\" text NOT NULL,\n  \"confidence\" real,\n  \"rationale\" text,\n  \"spam\" integer NOT NULL DEFAULT false,\n  \"status\" text NOT NULL,\n  \"created_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  \"updated_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  FOREIGN KEY (\"message_id\") REFERENCES \"messages\"(\"id\")\n);",
      "CREATE TABLE \"rules\" (\n  \"id\" text PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||\n  substr(lower(hex(randomblob(2))), 2) || '-' ||\n  substr('89ab', 1 + (abs(random()) % 4), 1) ||\n  substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),\n  \"account_id\" text NOT NULL,\n  \"kind\" text NOT NULL,\n  \"match\" text NOT NULL,\n  \"destination\" text NOT NULL,\n  \"priority\" integer NOT NULL DEFAULT 0,\n  \"provenance\" text NOT NULL DEFAULT 'manual',\n  \"enabled\" integer NOT NULL DEFAULT true,\n  \"created_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  \"hits\" integer NOT NULL DEFAULT 0,\n  \"last_hit_at\" integer,\n  \"demotions\" integer NOT NULL DEFAULT 0,\n  \"updated_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  \"retro_requested_at\" integer,\n  \"retro_done_at\" integer,\n  \"retro_cursor\" text,\n  \"retro_moved\" integer NOT NULL DEFAULT 0,\n  \"subject_contains\" text,\n  \"body_contains\" text\n);",
      "CREATE TABLE \"sessions\" (\n  \"id\" text PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||\n  substr(lower(hex(randomblob(2))), 2) || '-' ||\n  substr('89ab', 1 + (abs(random()) % 4), 1) ||\n  substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),\n  \"account_id\" text NOT NULL,\n  \"user_id\" text NOT NULL,\n  \"device_id\" text,\n  \"family_id\" text NOT NULL,\n  \"access_token_hash\" text,\n  \"scope\" text NOT NULL DEFAULT 'full',\n  \"access_expires_at\" integer NOT NULL,\n  \"refresh_expires_at\" integer NOT NULL,\n  \"last_twofa_at\" integer,\n  \"revoked_at\" integer,\n  \"created_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  \"last_seen_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  \"last_synced_at\" integer,\n  FOREIGN KEY (\"user_id\") REFERENCES \"users\"(\"id\"),\n  FOREIGN KEY (\"device_id\") REFERENCES \"devices\"(\"id\")\n);",
      "CREATE TABLE \"snippets\" (\n  \"id\" text PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||\n  substr(lower(hex(randomblob(2))), 2) || '-' ||\n  substr('89ab', 1 + (abs(random()) % 4), 1) ||\n  substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),\n  \"account_id\" text NOT NULL,\n  \"title\" text NOT NULL,\n  \"body\" text NOT NULL,\n  \"shortcut\" text,\n  \"created_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  \"updated_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))\n);",
      "CREATE TABLE \"tags\" (\n  \"id\" text PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||\n  substr(lower(hex(randomblob(2))), 2) || '-' ||\n  substr('89ab', 1 + (abs(random()) % 4), 1) ||\n  substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),\n  \"account_id\" text NOT NULL,\n  \"name\" text NOT NULL,\n  \"hue\" text NOT NULL DEFAULT 'moss',\n  \"created_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  \"updated_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))\n);",
      "CREATE TABLE \"thread_notes\" (\n  \"id\" text PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||\n  substr(lower(hex(randomblob(2))), 2) || '-' ||\n  substr('89ab', 1 + (abs(random()) % 4), 1) ||\n  substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),\n  \"account_id\" text NOT NULL,\n  \"thread_id\" text NOT NULL,\n  \"body\" text NOT NULL,\n  \"created_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  \"updated_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  FOREIGN KEY (\"thread_id\") REFERENCES \"threads\"(\"id\")\n);",
      "CREATE TABLE \"threads\" (\n  \"id\" text PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||\n  substr(lower(hex(randomblob(2))), 2) || '-' ||\n  substr('89ab', 1 + (abs(random()) % 4), 1) ||\n  substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),\n  \"account_id\" text NOT NULL,\n  \"subject\" text NOT NULL DEFAULT '',\n  \"participants\" text NOT NULL DEFAULT '[]',\n  \"last_message_at\" integer,\n  \"muted\" integer NOT NULL DEFAULT false,\n  \"updated_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  \"root_message_id_header\" text\n);",
      "CREATE TABLE \"tracker_events\" (\n  \"id\" text PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||\n  substr(lower(hex(randomblob(2))), 2) || '-' ||\n  substr('89ab', 1 + (abs(random()) % 4), 1) ||\n  substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),\n  \"account_id\" text NOT NULL,\n  \"message_id\" text NOT NULL,\n  \"kind\" text NOT NULL,\n  \"tracker_host\" text,\n  \"url\" text,\n  \"detected_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  FOREIGN KEY (\"message_id\") REFERENCES \"messages\"(\"id\")\n);",
      "CREATE TABLE \"unsubscribe_records\" (\n  \"id\" text PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||\n  substr(lower(hex(randomblob(2))), 2) || '-' ||\n  substr('89ab', 1 + (abs(random()) % 4), 1) ||\n  substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),\n  \"account_id\" text NOT NULL,\n  \"mailbox_id\" text NOT NULL,\n  \"list_key\" text NOT NULL,\n  \"state\" text NOT NULL,\n  \"refusal\" text,\n  \"http_status\" integer,\n  \"message_id\" text NOT NULL,\n  \"created_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  \"updated_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  FOREIGN KEY (\"mailbox_id\") REFERENCES \"mailboxes\"(\"id\"),\n  FOREIGN KEY (\"message_id\") REFERENCES \"messages\"(\"id\")\n);",
      "CREATE TABLE \"users\" (\n  \"id\" text PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||\n  substr(lower(hex(randomblob(2))), 2) || '-' ||\n  substr('89ab', 1 + (abs(random()) % 4), 1) ||\n  substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),\n  \"account_id\" text NOT NULL,\n  \"email\" text NOT NULL,\n  \"display_name\" text NOT NULL DEFAULT '',\n  \"email_verified_at\" integer,\n  \"created_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  CONSTRAINT \"users_account_id_email_unique\" UNIQUE (\"account_id\", \"email\"),\n  FOREIGN KEY (\"account_id\") REFERENCES \"accounts\"(\"id\")\n);",
      "CREATE TABLE \"workflow_proposals\" (\n  \"id\" text PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||\n  substr(lower(hex(randomblob(2))), 2) || '-' ||\n  substr('89ab', 1 + (abs(random()) % 4), 1) ||\n  substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),\n  \"account_id\" text NOT NULL,\n  \"name\" text NOT NULL,\n  \"rationale\" text NOT NULL DEFAULT '',\n  \"trigger\" text NOT NULL DEFAULT '{}',\n  \"steps\" text NOT NULL DEFAULT '[]',\n  \"source_pattern\" text,\n  \"status\" text NOT NULL DEFAULT 'open',\n  \"created_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))\n);",
      "CREATE TABLE \"workflow_runs\" (\n  \"id\" text PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||\n  substr(lower(hex(randomblob(2))), 2) || '-' ||\n  substr('89ab', 1 + (abs(random()) % 4), 1) ||\n  substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),\n  \"account_id\" text NOT NULL,\n  \"workflow_id\" text,\n  \"status\" text NOT NULL DEFAULT 'pending',\n  \"trigger\" text NOT NULL DEFAULT '{}',\n  \"log\" text NOT NULL DEFAULT '[]',\n  \"step_cursor\" integer NOT NULL DEFAULT 0,\n  \"reason\" text,\n  \"created_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  \"finished_at\" integer,\n  \"claimed_at\" integer,\n  FOREIGN KEY (\"workflow_id\") REFERENCES \"workflows\"(\"id\")\n);",
      "CREATE TABLE \"workflows\" (\n  \"id\" text PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||\n  substr(lower(hex(randomblob(2))), 2) || '-' ||\n  substr('89ab', 1 + (abs(random()) % 4), 1) ||\n  substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),\n  \"account_id\" text NOT NULL,\n  \"name\" text NOT NULL,\n  \"trigger\" text NOT NULL DEFAULT '{}',\n  \"steps\" text NOT NULL DEFAULT '[]',\n  \"enabled\" integer NOT NULL DEFAULT false,\n  \"provenance\" text NOT NULL DEFAULT 'user',\n  \"deleted_at\" integer,\n  \"created_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  \"updated_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))\n);",
      "CREATE INDEX \"approvals_account_status_idx\" ON \"approvals\" (\"account_id\", \"status\");",
      "CREATE INDEX \"attachments_account_message_idx\" ON \"attachments\" (\"account_id\", \"message_id\");",
      "CREATE UNIQUE INDEX \"away_replies_message_uq\" ON \"away_replies\" (\"account_id\", \"message_id\");",
      "CREATE INDEX \"away_replies_sender_idx\" ON \"away_replies\" (\"account_id\", \"sender\", \"decided_at\");",
      "CREATE UNIQUE INDEX \"away_responder_sent_episode_uq\" ON \"away_responder_sent\" (\"account_id\", \"sender\", \"responder_updated_at\");",
      "CREATE INDEX \"away_responder_sent_account_idx\" ON \"away_responder_sent\" (\"account_id\");",
      "CREATE INDEX \"change_log_move_to_inbox_idx\" ON \"change_log\" (\"account_id\", \"entity_id\") WHERE \"op\" = 'move' and \"meta\" ->> 'to' = 'INBOX';",
      "CREATE INDEX \"contact_notes_account_contact_idx\" ON \"contact_notes\" (\"account_id\", \"contact_id\");",
      "CREATE INDEX \"devices_user_idx\" ON \"devices\" (\"user_id\");",
      "CREATE INDEX \"drafts_account_updated_idx\" ON \"drafts\" (\"account_id\", \"updated_at\");",
      "CREATE INDEX \"drafts_scheduled_due_idx\" ON \"drafts\" (\"send_at\") WHERE \"status\" = 'scheduled';",
      "CREATE INDEX \"kb_entries_account_idx\" ON \"kb_entries\" (\"account_id\");",
      "CREATE INDEX \"learning_signals_account_idx\" ON \"learning_signals\" (\"account_id\");",
      "CREATE UNIQUE INDEX \"mailboxes_active_address_uq\" ON \"mailboxes\" (\"account_id\", lower(\"address\")) WHERE \"status\" <> 'disabled';",
      "CREATE INDEX \"message_bodies_withheld_idx\" ON \"message_bodies\" (\"withheld_reason\", \"message_id\") WHERE \"withheld_reason\" is not null;",
      "CREATE INDEX \"message_instances_message_idx\" ON \"message_instances\" (\"message_id\");",
      "CREATE INDEX \"message_states_account_state_idx\" ON \"message_states\" (\"account_id\", \"state\");",
      "CREATE INDEX \"message_tags_account_message_idx\" ON \"message_tags\" (\"account_id\", \"message_id\");",
      "CREATE INDEX \"message_tags_tag_idx\" ON \"message_tags\" (\"tag_id\");",
      "CREATE INDEX \"messages_account_thread_idx\" ON \"messages\" (\"account_id\", \"thread_id\");",
      "CREATE INDEX \"messages_account_message_id_header_idx\" ON \"messages\" (\"account_id\", \"message_id_header\");",
      "CREATE INDEX \"messages_account_mailbox_unread_idx\" ON \"messages\" (\"account_id\", \"mailbox_id\", \"unread\");",
      "CREATE INDEX \"messages_account_from_addr_idx\" ON \"messages\" (\"account_id\", lower(\"from_address\"), \"id\");",
      "CREATE INDEX \"messages_account_from_domain_idx\" ON \"messages\" (\"account_id\", substr(lower(\"from_address\"), instr(lower(\"from_address\"), '@') + 1), \"id\");",
      "CREATE INDEX \"notify_rules_account_idx\" ON \"notify_rules\" (\"account_id\");",
      "CREATE INDEX \"organizer_requests_mailbox_state_idx\" ON \"organizer_requests\" (\"mailbox_id\", \"state\");",
      "CREATE INDEX \"organizer_requests_account_state_idx\" ON \"organizer_requests\" (\"account_id\", \"state\");",
      "CREATE INDEX \"refresh_tokens_family_idx\" ON \"refresh_tokens\" (\"family_id\");",
      "CREATE INDEX \"refresh_tokens_session_idx\" ON \"refresh_tokens\" (\"session_id\");",
      "CREATE INDEX \"routing_decisions_account_message_idx\" ON \"routing_decisions\" (\"account_id\", \"message_id\");",
      "CREATE INDEX \"rules_retro_owed_idx\" ON \"rules\" (\"account_id\") WHERE \"retro_requested_at\" is not null and \"retro_done_at\" is null;",
      "CREATE INDEX \"sessions_user_idx\" ON \"sessions\" (\"user_id\");",
      "CREATE INDEX \"sessions_family_idx\" ON \"sessions\" (\"family_id\");",
      "CREATE INDEX \"sessions_access_token_hash_idx\" ON \"sessions\" (\"access_token_hash\");",
      "CREATE INDEX \"snippets_account_idx\" ON \"snippets\" (\"account_id\");",
      "CREATE UNIQUE INDEX \"tags_account_name_uq\" ON \"tags\" (\"account_id\", lower(\"name\"));",
      "CREATE INDEX \"thread_notes_account_thread_idx\" ON \"thread_notes\" (\"account_id\", \"thread_id\");",
      "CREATE INDEX \"threads_account_last_message_idx\" ON \"threads\" (\"account_id\", \"last_message_at\");",
      "CREATE UNIQUE INDEX \"threads_account_root_header_uq\" ON \"threads\" (\"account_id\", \"root_message_id_header\");",
      "CREATE INDEX \"tracker_events_account_message_idx\" ON \"tracker_events\" (\"account_id\", \"message_id\");",
      "CREATE INDEX \"tracker_events_account_detected_idx\" ON \"tracker_events\" (\"account_id\", \"detected_at\");",
      "CREATE UNIQUE INDEX \"unsubscribe_records_mailbox_list_uq\" ON \"unsubscribe_records\" (\"mailbox_id\", \"list_key\");",
      "CREATE INDEX \"unsubscribe_records_account_idx\" ON \"unsubscribe_records\" (\"account_id\");",
      "CREATE UNIQUE INDEX \"users_email_unique_idx\" ON \"users\" (\"email\");",
      "CREATE INDEX \"workflow_proposals_account_status_idx\" ON \"workflow_proposals\" (\"account_id\", \"status\");",
      "CREATE INDEX \"workflow_runs_account_status_idx\" ON \"workflow_runs\" (\"account_id\", \"status\");",
      "CREATE INDEX \"workflows_account_idx\" ON \"workflows\" (\"account_id\");",
      "CREATE VIRTUAL TABLE messages_fts USING fts5(\n  subject, from_address,\n  content='messages',\n  content_rowid='rowid',\n  tokenize='unicode61 remove_diacritics 2'\n);",
      "CREATE TRIGGER messages_fts_after_insert AFTER INSERT ON messages BEGIN\n  INSERT INTO messages_fts(rowid, subject, from_address) VALUES (new.rowid, new.subject, new.from_address);\nEND;",
      "CREATE TRIGGER messages_fts_after_delete AFTER DELETE ON messages BEGIN\n  INSERT INTO messages_fts(messages_fts, rowid, subject, from_address) VALUES ('delete', old.rowid, old.subject, old.from_address);\nEND;",
      "CREATE TRIGGER messages_fts_after_update AFTER UPDATE ON messages BEGIN\n  INSERT INTO messages_fts(messages_fts, rowid, subject, from_address) VALUES ('delete', old.rowid, old.subject, old.from_address);\n  INSERT INTO messages_fts(rowid, subject, from_address) VALUES (new.rowid, new.subject, new.from_address);\nEND;",
      "CREATE VIRTUAL TABLE message_bodies_fts USING fts5(\n  text,\n  content='message_bodies',\n  content_rowid='rowid',\n  tokenize='unicode61 remove_diacritics 2'\n);",
      "CREATE TRIGGER message_bodies_fts_after_insert AFTER INSERT ON message_bodies BEGIN\n  INSERT INTO message_bodies_fts(rowid, text) VALUES (new.rowid, new.text);\nEND;",
      "CREATE TRIGGER message_bodies_fts_after_delete AFTER DELETE ON message_bodies BEGIN\n  INSERT INTO message_bodies_fts(message_bodies_fts, rowid, text) VALUES ('delete', old.rowid, old.text);\nEND;",
      "CREATE TRIGGER message_bodies_fts_after_update AFTER UPDATE ON message_bodies BEGIN\n  INSERT INTO message_bodies_fts(message_bodies_fts, rowid, text) VALUES ('delete', old.rowid, old.text);\n  INSERT INTO message_bodies_fts(rowid, text) VALUES (new.rowid, new.text);\nEND;",
      "CREATE VIRTUAL TABLE kb_entries_fts USING fts5(\n  title, content,\n  content='kb_entries',\n  content_rowid='rowid',\n  tokenize='unicode61 remove_diacritics 2'\n);",
      "CREATE TRIGGER kb_entries_fts_after_insert AFTER INSERT ON kb_entries BEGIN\n  INSERT INTO kb_entries_fts(rowid, title, content) VALUES (new.rowid, new.title, new.content);\nEND;",
      "CREATE TRIGGER kb_entries_fts_after_delete AFTER DELETE ON kb_entries BEGIN\n  INSERT INTO kb_entries_fts(kb_entries_fts, rowid, title, content) VALUES ('delete', old.rowid, old.title, old.content);\nEND;",
      "CREATE TRIGGER kb_entries_fts_after_update AFTER UPDATE ON kb_entries BEGIN\n  INSERT INTO kb_entries_fts(kb_entries_fts, rowid, title, content) VALUES ('delete', old.rowid, old.title, old.content);\n  INSERT INTO kb_entries_fts(rowid, title, content) VALUES (new.rowid, new.title, new.content);\nEND;"
    ]
  },
  {
    "name": "0093_outbound_send_fingerprints.sql",
    "statements": [
      "CREATE TABLE \"outbound_send_fingerprints\" (\n  \"id\" text PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||\n  substr(lower(hex(randomblob(2))), 2) || '-' ||\n  substr('89ab', 1 + (abs(random()) % 4), 1) ||\n  substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),\n  \"account_id\" text NOT NULL,\n  \"mailbox_id\" text NOT NULL,\n  \"fingerprint\" text NOT NULL,\n  \"send_id\" text NOT NULL REFERENCES \"outbound_sends\"(\"id\") ON DELETE CASCADE,\n  \"created_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  CONSTRAINT \"outbound_send_fingerprints_content_uq\" UNIQUE (\"account_id\", \"mailbox_id\", \"fingerprint\"),\n  CONSTRAINT \"outbound_send_fingerprints_hex\" CHECK (length(\"fingerprint\") = 64 AND \"fingerprint\" NOT GLOB '*[^0-9a-f]*')\n);"
    ]
  },
  {
    "name": "0094_request_kinds_moves_profile.sql",
    "statements": [
      "CREATE TABLE \"mailbox_profile_mirror\" (\n  \"mailbox_id\" text PRIMARY KEY NOT NULL,\n  \"account_id\" text NOT NULL,\n  \"uidvalidity\" integer,\n  \"uid\" integer,\n  \"doc\" text NOT NULL,\n  \"read_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))\n);",
      "CREATE INDEX \"mailbox_profile_mirror_account_idx\" ON \"mailbox_profile_mirror\" (\"account_id\");"
    ]
  },
  {
    "name": "0095_outbound_send_resolution.sql",
    "statements": [
      "CREATE TABLE \"outbound_sends__0095\" (\n  \"id\" text PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||\n  substr(lower(hex(randomblob(2))), 2) || '-' ||\n  substr('89ab', 1 + (abs(random()) % 4), 1) ||\n  substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),\n  \"account_id\" text NOT NULL,\n  \"idempotency_key\" text NOT NULL,\n  \"draft_id\" text,\n  \"minted_message_id\" text NOT NULL,\n  \"provider_message_id\" text,\n  \"status\" text NOT NULL DEFAULT 'pending',\n  \"sent_at\" integer,\n  \"created_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  \"resolved_by\" text,\n  \"resolved_at\" integer,\n  CONSTRAINT \"outbound_sends_account_id_idempotency_key_unique\" UNIQUE (\"account_id\", \"idempotency_key\"),\n  FOREIGN KEY (\"draft_id\") REFERENCES \"drafts\"(\"id\") ON DELETE SET NULL\n);",
      "INSERT INTO \"outbound_sends__0095\"\n  (\"id\", \"account_id\", \"idempotency_key\", \"draft_id\", \"minted_message_id\",\n   \"provider_message_id\", \"status\", \"sent_at\", \"created_at\")\nSELECT \"id\", \"account_id\", \"idempotency_key\", \"draft_id\", \"minted_message_id\",\n       \"provider_message_id\", \"status\", \"sent_at\", \"created_at\"\n  FROM \"outbound_sends\";",
      "DROP TABLE \"outbound_sends\";",
      "ALTER TABLE \"outbound_sends__0095\" RENAME TO \"outbound_sends\";"
    ]
  },
  {
    "name": "0096_away_piles.sql",
    "statements": [
      "ALTER TABLE \"away_responders\" ADD COLUMN \"piles\" text NOT NULL DEFAULT '[\"INBOX\"]';",
      "ALTER TABLE \"away_sender_state\" ADD COLUMN \"undeliverable_at\" integer;"
    ]
  },
  {
    "name": "0097_folder_state_last_error_class.sql",
    "statements": [
      "ALTER TABLE \"folder_state\" ADD COLUMN \"last_error_class\" text;"
    ]
  },
  {
    "name": "0098_signature_html.sql",
    "statements": [
      "ALTER TABLE \"mailboxes\" ADD COLUMN \"signature_html\" text;"
    ]
  },
  {
    "name": "0099_folder_state_trashed_from.sql",
    "statements": [
      "ALTER TABLE \"folder_state\" ADD COLUMN \"trashed_from\" text;"
    ]
  },
  {
    "name": "0107_release_held_at.sql",
    "statements": [
      "ALTER TABLE \"rules\" ADD COLUMN \"release_held_at\" integer;"
    ]
  },
  {
    "name": "0108_mailbox_signed_out_at.sql",
    "statements": [
      "ALTER TABLE \"mailboxes\" ADD COLUMN \"signed_out_at\" integer;"
    ]
  },
  {
    "name": "0109_gate_release_done_at.sql",
    "statements": [
      "ALTER TABLE \"account_settings\" ADD COLUMN \"gate_release_done_at\" integer;"
    ]
  },
  {
    "name": "0110_resurface_time.sql",
    "statements": [
      "ALTER TABLE \"account_settings\" ADD COLUMN \"resurface_time\" text;"
    ]
  },
  {
    "name": "0111_mailbox_erased_at.sql",
    "statements": [
      "ALTER TABLE \"mailboxes\" ADD COLUMN \"erased_at\" integer;"
    ]
  },
  {
    "name": "0112_idempotency_erased_at.sql",
    "statements": [
      "ALTER TABLE \"idempotency_keys\" ADD COLUMN \"erased_at\" integer;"
    ]
  },
  {
    "name": "0113_refresh_consumed_by_attempt.sql",
    "statements": [
      "ALTER TABLE \"refresh_tokens\" ADD COLUMN \"consumed_by_attempt\" text;"
    ]
  },
  {
    "name": "0114_away_rotation_stamp.sql",
    "statements": [
      "ALTER TABLE \"away_responders\" ADD COLUMN \"last_considered_at\" integer NOT NULL DEFAULT 0;"
    ]
  },
  {
    "name": "0115_first_sync_budget_stop.sql",
    "statements": [
      "ALTER TABLE \"mailbox_folders\" ADD COLUMN \"budget_stop_uid\" integer;",
      "ALTER TABLE \"mailbox_folders\" ADD COLUMN \"budget_stop_uidvalidity\" integer;"
    ]
  },
  {
    "name": "0116_unsub_drain_cursor.sql",
    "statements": [
      "CREATE TABLE IF NOT EXISTS \"unsubscribe_examined\" (\n\t\"message_id\" text PRIMARY KEY NOT NULL,\n\t\"record_id\" text NOT NULL,\n\t\"account_id\" text NOT NULL,\n\t\"created_at\" integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,\n\tFOREIGN KEY (\"message_id\") REFERENCES \"messages\"(\"id\"),\n\tFOREIGN KEY (\"record_id\") REFERENCES \"unsubscribe_records\"(\"id\")\n);",
      "CREATE INDEX IF NOT EXISTS \"unsubscribe_examined_record_idx\" ON \"unsubscribe_examined\" (\"record_id\");",
      "CREATE TABLE IF NOT EXISTS \"unsubscribe_drain_state\" (\n\t\"pass\" text PRIMARY KEY NOT NULL,\n\t\"cursor_at\" integer,\n\t\"cursor_message_id\" text,\n\t\"updated_at\" integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,\n\tCONSTRAINT \"unsubscribe_drain_state_cursor_pair\" CHECK ((\"cursor_at\" IS NULL) = (\"cursor_message_id\" IS NULL))\n);",
      "CREATE INDEX IF NOT EXISTS \"folder_state_desired_updated_idx\" ON \"folder_state\" (\"desired_folder\",\"updated_at\",\"message_id\");"
    ]
  },
  {
    "name": "0117_junk_rescues.sql",
    "statements": [
      "CREATE TABLE \"junk_rescues\" (\n  \"id\" text PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||\n  substr(lower(hex(randomblob(2))), 2) || '-' ||\n  substr('89ab', 1 + (abs(random()) % 4), 1) ||\n  substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),\n  \"account_id\" text NOT NULL,\n  \"mailbox_id\" text NOT NULL REFERENCES \"mailboxes\"(\"id\"),\n  \"folder\" text NOT NULL,\n  \"uidvalidity\" integer NOT NULL,\n  \"uid\" integer NOT NULL,\n  \"status\" text NOT NULL DEFAULT 'pending',\n  \"attempts\" integer NOT NULL DEFAULT 0,\n  \"next_attempt_at\" integer,\n  \"last_error_class\" text,\n  \"requested_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  \"updated_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  CONSTRAINT \"junk_rescues_locator_uq\" UNIQUE (\"mailbox_id\", \"folder\", \"uidvalidity\", \"uid\"),\n  CONSTRAINT \"junk_rescues_status_closed\" CHECK (\"status\" in ('pending', 'refused'))\n);",
      "CREATE INDEX \"junk_rescues_due_idx\" ON \"junk_rescues\" (\"mailbox_id\",\"next_attempt_at\") WHERE \"status\" = 'pending';"
    ]
  },
  {
    "name": "0118_account_isolation.sql",
    "statements": [
      "CREATE UNIQUE INDEX \"mailboxes_id_account_uq\" ON \"mailboxes\" (\"id\", \"account_id\");",
      "CREATE UNIQUE INDEX \"messages_id_account_uq\" ON \"messages\" (\"id\", \"account_id\");",
      "CREATE UNIQUE INDEX \"threads_id_account_uq\" ON \"threads\" (\"id\", \"account_id\");",
      "CREATE UNIQUE INDEX \"contacts_id_account_uq\" ON \"contacts\" (\"id\", \"account_id\");",
      "CREATE UNIQUE INDEX \"tags_id_account_uq\" ON \"tags\" (\"id\", \"account_id\");",
      "CREATE UNIQUE INDEX \"drafts_id_account_uq\" ON \"drafts\" (\"id\", \"account_id\");",
      "CREATE UNIQUE INDEX \"outbound_sends_id_account_uq\" ON \"outbound_sends\" (\"id\", \"account_id\");",
      "CREATE UNIQUE INDEX \"routing_decisions_id_account_uq\" ON \"routing_decisions\" (\"id\", \"account_id\");",
      "CREATE UNIQUE INDEX \"rules_id_account_uq\" ON \"rules\" (\"id\", \"account_id\");",
      "CREATE UNIQUE INDEX \"workflows_id_account_uq\" ON \"workflows\" (\"id\", \"account_id\");",
      "CREATE UNIQUE INDEX \"users_id_account_uq\" ON \"users\" (\"id\", \"account_id\");",
      "CREATE UNIQUE INDEX \"devices_id_account_uq\" ON \"devices\" (\"id\", \"account_id\");",
      "CREATE UNIQUE INDEX \"sessions_id_account_uq\" ON \"sessions\" (\"id\", \"account_id\");",
      "CREATE UNIQUE INDEX \"mailbox_folders_id_mailbox_uq\" ON \"mailbox_folders\" (\"id\", \"mailbox_id\");"
    ]
  },
  {
    "name": "0119_messages_arrived_at.sql",
    "statements": [
      "ALTER TABLE \"messages\" ADD COLUMN \"arrived_at\" integer;"
    ]
  },
  {
    "name": "0120_held_release_dismissed.sql",
    "statements": [
      "ALTER TABLE \"account_settings\" ADD COLUMN \"held_release_dismissed\" text;"
    ]
  },
  {
    "name": "0121_release_refusal.sql",
    "statements": [
      "ALTER TABLE \"mailboxes\" ADD COLUMN \"release_refusal\" text;"
    ]
  },
  {
    "name": "0122_change_log_retention.sql",
    "statements": [
      "ALTER TABLE \"account_sync_state\" ADD COLUMN \"pruned_through_seq\" integer NOT NULL DEFAULT 0;"
    ]
  },
  {
    "name": "0125_message_search.sql",
    "statements": [
      "CREATE TABLE IF NOT EXISTS \"message_search\" (\n  \"message_id\" text PRIMARY KEY NOT NULL,\n  \"account_id\" text NOT NULL,\n  \"terms\" text NOT NULL DEFAULT '',\n  \"source\" text NOT NULL,\n  \"built_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  CONSTRAINT \"message_search_source_closed\" CHECK (\"source\" IN ('text', 'html', 'headers_only')),\n  FOREIGN KEY (\"message_id\") REFERENCES \"messages\"(\"id\")\n);",
      "CREATE INDEX IF NOT EXISTS \"message_search_account_idx\" ON \"message_search\" (\"account_id\", \"message_id\");",
      "CREATE INDEX IF NOT EXISTS \"messages_account_msg_order_idx\" ON \"messages\" (\"account_id\", \"date\" DESC, \"id\" DESC) WHERE \"deleted_at\" IS NULL;",
      "ALTER TABLE \"account_settings\" ADD COLUMN \"search_index_built_at\" integer;"
    ]
  },
  {
    "name": "0126_mailbox_erasure_done.sql",
    "statements": [
      "ALTER TABLE \"mailboxes\" ADD COLUMN \"erasure_done_at\" integer;",
      "UPDATE \"mailboxes\" SET \"erasure_done_at\" = \"erased_at\"\n  WHERE \"erased_at\" IS NOT NULL AND \"erasure_done_at\" IS NULL;"
    ]
  },
  {
    "name": "0127_mailbox_signed_out_meta.sql",
    "statements": [
      "ALTER TABLE \"mailboxes\" ADD COLUMN \"signed_out_meta\" text;"
    ]
  },
  {
    "name": "0128_rule_person_decided.sql",
    "statements": [
      "ALTER TABLE \"rules\" ADD COLUMN \"person_decided_at\" integer;"
    ]
  },
  {
    "name": "0129_profile_import_ask.sql",
    "statements": [
      "ALTER TABLE \"mailboxes\" ADD COLUMN \"profile_import_ask_fingerprint\" text;",
      "ALTER TABLE \"mailboxes\" ADD COLUMN \"profile_import_ask_at\" integer;",
      "ALTER TABLE \"mailboxes\" ADD COLUMN \"profile_import_ask_outcome\" text;",
      "ALTER TABLE \"mailboxes\" ADD COLUMN \"profile_import_ask_reason\" text;"
    ]
  },
  {
    "name": "0130_mailbox_sync_soft_states.sql",
    "statements": [
      "ALTER TABLE \"mailboxes\" ADD COLUMN \"sync_progress_at\" integer;"
    ]
  },
  {
    "name": "0132_mailbox_sent_folder.sql",
    "statements": [
      "ALTER TABLE \"mailboxes\" ADD COLUMN \"sent_folder\" text;"
    ]
  },
  {
    "name": "0133_screener_auto_act.sql",
    "statements": [
      "ALTER TABLE \"account_settings\" ADD COLUMN \"screener_auto_act_at\" integer;",
      "ALTER TABLE \"routing_decisions\" ADD COLUMN \"act_refused_at\" integer;",
      "ALTER TABLE \"routing_decisions\" ADD COLUMN \"act_refusal\" text CONSTRAINT \"routing_decisions_act_refusal_closed\" CHECK (\"act_refusal\" in ('account_erased', 'not_organizer', 'mailbox_removed', 'store_fault'));"
    ]
  },
  {
    "name": "0135_organizer_parked_at.sql",
    "statements": [
      "ALTER TABLE \"mailboxes\" ADD COLUMN \"organizer_parked_at\" integer;"
    ]
  },
  {
    "name": "0136_screener_probe_indexes.sql",
    "statements": [
      "CREATE INDEX IF NOT EXISTS \"rules_account_match_key_idx\" ON \"rules\" (\"account_id\", trim(lower(\"match\"))) WHERE \"enabled\";",
      "CREATE INDEX IF NOT EXISTS \"approvals_account_message_idx\" ON \"approvals\" (\"account_id\", \"message_id\") WHERE \"message_id\" IS NOT NULL;",
      "CREATE INDEX IF NOT EXISTS \"drafts_account_reply_idx\" ON \"drafts\" (\"account_id\", \"in_reply_to_message_id\") WHERE \"in_reply_to_message_id\" IS NOT NULL;"
    ]
  },
  {
    "name": "0137_draft_forward_of.sql",
    "statements": [
      "ALTER TABLE \"drafts\" ADD COLUMN \"forward_of_message_id\" text REFERENCES \"messages\"(\"id\") CONSTRAINT \"drafts_reply_xor_forward\" CHECK (\"in_reply_to_message_id\" IS NULL OR \"forward_of_message_id\" IS NULL);"
    ]
  },
  {
    "name": "0138_auto_filing_undone_at.sql",
    "statements": [
      "ALTER TABLE \"folder_state\" ADD COLUMN \"auto_filing_undone_at\" integer;"
    ]
  },
  {
    "name": "0138_device_search_stems.sql",
    "statements": [
      "DROP TRIGGER IF EXISTS messages_fts_after_insert;",
      "DROP TRIGGER IF EXISTS messages_fts_after_delete;",
      "DROP TRIGGER IF EXISTS messages_fts_after_update;",
      "DROP TRIGGER IF EXISTS message_bodies_fts_after_insert;",
      "DROP TRIGGER IF EXISTS message_bodies_fts_after_delete;",
      "DROP TRIGGER IF EXISTS message_bodies_fts_after_update;",
      "DROP TABLE IF EXISTS messages_fts;",
      "DROP TABLE IF EXISTS message_bodies_fts;",
      "CREATE VIRTUAL TABLE messages_fts USING fts5(\n  subject, from_address,\n  content='messages',\n  content_rowid='rowid',\n  tokenize='porter unicode61 remove_diacritics 2'\n);",
      "CREATE VIRTUAL TABLE message_bodies_fts USING fts5(\n  text,\n  content='message_bodies',\n  content_rowid='rowid',\n  tokenize='porter unicode61 remove_diacritics 2'\n);",
      "CREATE TRIGGER messages_fts_after_insert AFTER INSERT ON messages BEGIN\n  INSERT INTO messages_fts(rowid, subject, from_address) VALUES (new.rowid, new.subject, new.from_address);\nEND;",
      "CREATE TRIGGER messages_fts_after_delete AFTER DELETE ON messages BEGIN\n  INSERT INTO messages_fts(messages_fts, rowid, subject, from_address) VALUES ('delete', old.rowid, old.subject, old.from_address);\nEND;",
      "CREATE TRIGGER messages_fts_after_update AFTER UPDATE ON messages BEGIN\n  INSERT INTO messages_fts(messages_fts, rowid, subject, from_address) VALUES ('delete', old.rowid, old.subject, old.from_address);\n  INSERT INTO messages_fts(rowid, subject, from_address) VALUES (new.rowid, new.subject, new.from_address);\nEND;",
      "CREATE TRIGGER message_bodies_fts_after_insert AFTER INSERT ON message_bodies BEGIN\n  INSERT INTO message_bodies_fts(rowid, text) VALUES (new.rowid, new.text);\nEND;",
      "CREATE TRIGGER message_bodies_fts_after_delete AFTER DELETE ON message_bodies BEGIN\n  INSERT INTO message_bodies_fts(message_bodies_fts, rowid, text) VALUES ('delete', old.rowid, old.text);\nEND;",
      "CREATE TRIGGER message_bodies_fts_after_update AFTER UPDATE ON message_bodies BEGIN\n  INSERT INTO message_bodies_fts(message_bodies_fts, rowid, text) VALUES ('delete', old.rowid, old.text);\n  INSERT INTO message_bodies_fts(rowid, text) VALUES (new.rowid, new.text);\nEND;",
      "INSERT INTO messages_fts(messages_fts) VALUES('rebuild');",
      "INSERT INTO message_bodies_fts(message_bodies_fts) VALUES('rebuild');"
    ]
  },
  {
    "name": "0139_messages_arrival_order.sql",
    "statements": [
      "CREATE INDEX IF NOT EXISTS \"messages_account_arrival_order_idx\" ON \"messages\" (\"account_id\", (case when \"arrived_at\" is null then coalesce(\"date\", 0) when \"date\" is null then \"arrived_at\" when abs(\"date\" - \"arrived_at\") <= 172800000 then \"date\" else \"arrived_at\" end) DESC, \"id\" DESC) WHERE \"deleted_at\" IS NULL;"
    ]
  },
  {
    "name": "0141_screener_floor_version.sql",
    "statements": [
      "ALTER TABLE \"folder_state\" ADD COLUMN \"screener_floor_version\" integer;"
    ]
  },
  {
    "name": "0144_rule_person_decided_backfill.sql",
    "statements": [
      "UPDATE \"rules\" SET \"provenance\" = 'manual', \"person_decided_at\" = \"created_at\"\n WHERE \"kind\" = 'sender' AND \"provenance\" = 'promoted' AND \"person_decided_at\" IS NULL\n   AND \"subject_contains\" IS NULL AND \"body_contains\" IS NULL AND \"destination\" = 'INBOX'\n   AND NOT EXISTS (SELECT 1 FROM \"learning_signals\" s\n                    WHERE s.\"account_id\" = \"rules\".\"account_id\" AND s.\"kind\" = 'screener'\n                      AND s.\"destination\" = 'INBOX'\n                      AND lower(s.\"sender_address\") = trim(lower(\"rules\".\"match\")))\n   AND NOT EXISTS (SELECT 1 FROM \"graduations\" g\n                    WHERE g.\"account_id\" = \"rules\".\"account_id\" AND g.\"action\" = 'route'\n                      AND g.\"graduated_at\" IS NOT NULL\n                      AND g.\"pattern_key\" = 'sender:' || trim(lower(\"rules\".\"match\")) || '→INBOX');",
      "UPDATE \"rules\" SET \"provenance\" = 'manual', \"person_decided_at\" = \"rules\".\"created_at\"\n  FROM (SELECT s.\"account_id\", lower(s.\"sender_address\") AS \"sender\",\n               max(CASE WHEN s.\"destination\" IN ('ohmail/Quarantine', 'ohmail/Screened')\n                         AND s.\"triggering_action_id\" NOT LIKE 'screener:auto:%' THEN s.\"created_at\" END) AS \"last_out\",\n               max(CASE WHEN s.\"destination\" = 'INBOX'\n                         AND s.\"triggering_action_id\" LIKE 'screener:auto:%' THEN s.\"created_at\" END) AS \"last_admit\"\n          FROM \"learning_signals\" s\n         WHERE s.\"kind\" = 'screener'\n         GROUP BY s.\"account_id\", lower(s.\"sender_address\")) AS \"o\"\n WHERE \"o\".\"account_id\" = \"rules\".\"account_id\" AND \"o\".\"sender\" = trim(lower(\"rules\".\"match\"))\n   AND \"rules\".\"kind\" = 'sender' AND \"rules\".\"provenance\" = 'promoted' AND \"rules\".\"person_decided_at\" IS NULL\n   AND \"rules\".\"subject_contains\" IS NULL AND \"rules\".\"body_contains\" IS NULL AND \"rules\".\"destination\" = 'INBOX'\n   AND \"rules\".\"created_at\" > \"o\".\"last_out\"\n   AND (\"o\".\"last_admit\" IS NULL OR \"o\".\"last_admit\" < \"o\".\"last_out\")\n   AND NOT EXISTS (SELECT 1 FROM \"graduations\" g\n                    WHERE g.\"account_id\" = \"rules\".\"account_id\" AND g.\"action\" = 'route'\n                      AND g.\"pattern_key\" = 'sender:' || \"o\".\"sender\" || '→INBOX'\n                      AND g.\"graduated_at\" >= \"o\".\"last_out\");",
      "UPDATE \"rules\" SET \"person_decided_at\" = \"created_at\"\n WHERE \"kind\" = 'sender' AND \"provenance\" = 'promoted' AND \"person_decided_at\" IS NULL\n   AND \"subject_contains\" IS NULL AND \"body_contains\" IS NULL\n   AND \"destination\" IN ('INBOX', 'ohmail/News', 'ohmail/Reads', 'ohmail/Receipts')\n   AND EXISTS (SELECT 1 FROM \"learning_signals\" s\n                WHERE s.\"account_id\" = \"rules\".\"account_id\" AND s.\"kind\" = 'screener'\n                  AND lower(s.\"sender_address\") = trim(lower(\"rules\".\"match\"))\n                  AND s.\"triggering_action_id\" NOT LIKE 'screener:auto:%'\n                  AND (CASE WHEN s.\"destination\" = 'ohmail/Reads' THEN 'ohmail/News' ELSE s.\"destination\" END)\n                    = (CASE WHEN \"rules\".\"destination\" = 'ohmail/Reads' THEN 'ohmail/News' ELSE \"rules\".\"destination\" END));",
      "CREATE INDEX IF NOT EXISTS \"rules_account_key_idx\" ON \"rules\" (\"account_id\", trim(lower(\"match\")));"
    ]
  },
  {
    "name": "0145_press_decided_at.sql",
    "statements": [
      "ALTER TABLE \"folder_state\" ADD COLUMN \"decided_at\" integer;",
      "ALTER TABLE \"flag_state\" ADD COLUMN \"decided_at\" integer;",
      "ALTER TABLE \"message_states\" ADD COLUMN \"decided_at\" integer;"
    ]
  },
  {
    "name": "0146_rule_person_decided_followup.sql",
    "statements": [
      "UPDATE \"rules\" SET \"person_decided_at\" = \"created_at\" WHERE \"kind\" = 'sender' AND \"provenance\" = 'promoted' AND \"person_decided_at\" IS NULL AND \"subject_contains\" IS NULL AND \"body_contains\" IS NULL AND \"destination\" IN ('INBOX', 'ohmail/News', 'ohmail/Reads', 'ohmail/Receipts') AND EXISTS (SELECT 1 FROM \"contacts\" c WHERE c.\"account_id\" = \"rules\".\"account_id\" AND lower(c.\"address\") = trim(lower(\"rules\".\"match\"))) AND NOT EXISTS (SELECT 1 FROM \"learning_signals\" s WHERE s.\"account_id\" = \"rules\".\"account_id\" AND s.\"kind\" = 'screener' AND lower(s.\"sender_address\") = trim(lower(\"rules\".\"match\"))) AND NOT EXISTS (SELECT 1 FROM \"graduations\" g WHERE g.\"account_id\" = \"rules\".\"account_id\" AND g.\"action\" = 'route' AND g.\"graduated_at\" IS NOT NULL AND substr(g.\"pattern_key\", 1, length('sender:' || trim(lower(\"rules\".\"match\")) || '→')) = 'sender:' || trim(lower(\"rules\".\"match\")) || '→');",
      "UPDATE \"rules\" SET \"provenance\" = 'manual', \"person_decided_at\" = \"rules\".\"created_at\" FROM (SELECT s.\"account_id\", lower(s.\"sender_domain\") AS \"domain\", max(CASE WHEN s.\"destination\" IN ('ohmail/Quarantine', 'ohmail/Screened') AND s.\"triggering_action_id\" NOT LIKE 'screener:auto:%' THEN s.\"created_at\" END) AS \"last_out\" FROM \"learning_signals\" s WHERE s.\"kind\" = 'screener' AND s.\"sender_address\" IS NULL AND s.\"sender_domain\" IS NOT NULL GROUP BY s.\"account_id\", lower(s.\"sender_domain\")) AS \"o\" WHERE \"o\".\"account_id\" = \"rules\".\"account_id\" AND \"o\".\"domain\" = substr(trim(lower(\"rules\".\"match\")), instr(trim(lower(\"rules\".\"match\")), '@') + 1) AND \"rules\".\"kind\" = 'sender' AND \"rules\".\"provenance\" = 'promoted' AND \"rules\".\"person_decided_at\" IS NULL AND \"rules\".\"subject_contains\" IS NULL AND \"rules\".\"body_contains\" IS NULL AND \"rules\".\"destination\" = 'INBOX' AND \"rules\".\"created_at\" > \"o\".\"last_out\" AND NOT EXISTS (SELECT 1 FROM \"learning_signals\" a WHERE a.\"account_id\" = \"rules\".\"account_id\" AND a.\"kind\" = 'screener' AND a.\"destination\" = 'INBOX' AND a.\"triggering_action_id\" LIKE 'screener:auto:%' AND lower(a.\"sender_address\") = trim(lower(\"rules\".\"match\")) AND a.\"created_at\" >= \"o\".\"last_out\") AND NOT EXISTS (SELECT 1 FROM \"graduations\" g WHERE g.\"account_id\" = \"rules\".\"account_id\" AND g.\"action\" = 'route' AND g.\"pattern_key\" = 'sender:' || trim(lower(\"rules\".\"match\")) || '→INBOX' AND g.\"graduated_at\" >= \"o\".\"last_out\");"
    ]
  },
  {
    "name": "0147_messages_open_read_at.sql",
    "statements": [
      "ALTER TABLE \"messages\" ADD COLUMN \"open_read_at\" integer;"
    ]
  },
  {
    "name": "0148_messages_sender_check.sql",
    "statements": [
      "ALTER TABLE \"messages\" ADD COLUMN \"sender_check\" text CONSTRAINT \"messages_sender_check_closed\" CHECK (\"sender_check\" in ('none', 'impersonation'));",
      "ALTER TABLE \"messages\" ADD COLUMN \"sender_check_brand\" text;",
      "ALTER TABLE \"contacts\" ADD COLUMN \"source\" text;",
      "CREATE INDEX IF NOT EXISTS \"messages_sender_check_owed_idx\" ON \"messages\" (\"account_id\", \"id\") WHERE \"sender_check\" IS NULL;"
    ]
  },
  {
    "name": "0149_messages_sender_check_by.sql",
    "statements": [
      "ALTER TABLE \"messages\" ADD COLUMN \"sender_check_by\" text CONSTRAINT \"messages_sender_check_by_closed\" CHECK (\"sender_check_by\" in ('ingest', 'backfill'));"
    ]
  },
  {
    "name": "0150_list_addresses.sql",
    "statements": [
      "CREATE TABLE IF NOT EXISTS \"list_addresses\" (\n  \"account_id\" text NOT NULL,\n  \"address\" text NOT NULL,\n  \"first_seen_at\" integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,\n  \"last_seen_at\" integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,\n  \"consented_brands\" text DEFAULT '[]' NOT NULL,\n  CONSTRAINT \"list_addresses_account_id_address_pk\" PRIMARY KEY (\"account_id\", \"address\")\n);",
      "ALTER TABLE \"account_settings\" ADD COLUMN \"list_addresses_scanned_at\" integer;"
    ]
  },
  {
    "name": "0151_mailboxes_gap_since.sql",
    "statements": [
      "ALTER TABLE \"mailboxes\" ADD COLUMN \"gap_since\" integer;",
      "ALTER TABLE \"mailboxes\" ADD COLUMN \"gap_letters\" integer;",
      "ALTER TABLE \"mailboxes\" ADD COLUMN \"gap_pressed_at\" integer;"
    ]
  },
  {
    "name": "0154_messages_recipient_keys.sql",
    "statements": [
      "CREATE TABLE IF NOT EXISTS \"message_recipients\" (\n  \"account_id\" text NOT NULL,\n  \"message_id\" text NOT NULL,\n  \"address\" text NOT NULL,\n  PRIMARY KEY (\"message_id\", \"address\")\n);",
      "CREATE INDEX IF NOT EXISTS \"message_recipients_account_address_idx\" ON \"message_recipients\" (\"account_id\", \"address\", \"message_id\");",
      "CREATE TRIGGER IF NOT EXISTS messages_recipients_after_insert AFTER INSERT ON messages BEGIN\n  INSERT OR IGNORE INTO message_recipients (account_id, message_id, address)\n    SELECT new.account_id, new.id, lower(je.value ->> '$.address')\n      FROM json_each(CASE WHEN json_valid(new.to_addresses) THEN new.to_addresses ELSE '[]' END) je\n     WHERE je.type = 'object' AND coalesce(je.value ->> '$.address', '') <> '' AND length(je.value ->> '$.address') <= 254;\n  INSERT OR IGNORE INTO message_recipients (account_id, message_id, address)\n    SELECT new.account_id, new.id, lower(je.value ->> '$.address')\n      FROM json_each(CASE WHEN json_valid(new.cc_addresses) THEN new.cc_addresses ELSE '[]' END) je\n     WHERE je.type = 'object' AND coalesce(je.value ->> '$.address', '') <> '' AND length(je.value ->> '$.address') <= 254;\nEND;",
      "CREATE TRIGGER IF NOT EXISTS messages_recipients_after_update AFTER UPDATE OF to_addresses, cc_addresses, account_id ON messages BEGIN\n  DELETE FROM message_recipients WHERE message_id = old.id;\n  INSERT OR IGNORE INTO message_recipients (account_id, message_id, address)\n    SELECT new.account_id, new.id, lower(je.value ->> '$.address')\n      FROM json_each(CASE WHEN json_valid(new.to_addresses) THEN new.to_addresses ELSE '[]' END) je\n     WHERE je.type = 'object' AND coalesce(je.value ->> '$.address', '') <> '' AND length(je.value ->> '$.address') <= 254;\n  INSERT OR IGNORE INTO message_recipients (account_id, message_id, address)\n    SELECT new.account_id, new.id, lower(je.value ->> '$.address')\n      FROM json_each(CASE WHEN json_valid(new.cc_addresses) THEN new.cc_addresses ELSE '[]' END) je\n     WHERE je.type = 'object' AND coalesce(je.value ->> '$.address', '') <> '' AND length(je.value ->> '$.address') <= 254;\nEND;",
      "CREATE TRIGGER IF NOT EXISTS messages_recipients_after_delete AFTER DELETE ON messages BEGIN\n  DELETE FROM message_recipients WHERE message_id = old.id;\nEND;",
      "INSERT OR IGNORE INTO message_recipients (account_id, message_id, address)\n  SELECT m.account_id, m.id, lower(je.value ->> '$.address')\n    FROM messages m, json_each(CASE WHEN json_valid(m.to_addresses) THEN m.to_addresses ELSE '[]' END) je\n   WHERE je.type = 'object' AND coalesce(je.value ->> '$.address', '') <> '' AND length(je.value ->> '$.address') <= 254;",
      "INSERT OR IGNORE INTO message_recipients (account_id, message_id, address)\n  SELECT m.account_id, m.id, lower(je.value ->> '$.address')\n    FROM messages m, json_each(CASE WHEN json_valid(m.cc_addresses) THEN m.cc_addresses ELSE '[]' END) je\n   WHERE je.type = 'object' AND coalesce(je.value ->> '$.address', '') <> '' AND length(je.value ->> '$.address') <= 254;"
    ]
  },
  {
    "name": "0155_outbound_sends_rearm.sql",
    "statements": [
      "ALTER TABLE \"outbound_sends\" ADD COLUMN \"attempts\" integer NOT NULL DEFAULT 1;",
      "ALTER TABLE \"outbound_sends\" ADD COLUMN \"retry_until\" integer;",
      "ALTER TABLE \"outbound_sends\" ADD COLUMN \"retry_refusal\" text;"
    ]
  },
  {
    "name": "0156_routing_decisions_sender_reason.sql",
    "statements": [
      "ALTER TABLE \"routing_decisions\" ADD COLUMN \"sender_reason\" text;"
    ]
  },
  {
    "name": "0157_messages_sender_date.sql",
    "statements": [
      "CREATE INDEX IF NOT EXISTS \"messages_account_sender_date_idx\" ON \"messages\" (\"account_id\", lower(\"from_address\"), coalesce(\"date\", \"created_at\"));"
    ]
  },
  {
    "name": "0158_mailboxes_gap_strangers.sql",
    "statements": [
      "ALTER TABLE \"mailboxes\" ADD COLUMN \"gap_strangers\" integer;"
    ]
  },
  {
    "name": "0159_rules_settled_press_at.sql",
    "statements": [
      "ALTER TABLE \"rules\" ADD COLUMN \"settled_press_at\" integer;"
    ]
  },
  {
    "name": "0160_folder_state_outstanding.sql",
    "statements": [
      "ALTER TABLE \"folder_state\" ADD COLUMN \"outstanding_account_id\" text;",
      "CREATE TRIGGER IF NOT EXISTS folder_state_outstanding_account_insert AFTER INSERT ON folder_state\n  WHEN NEW.\"reconcile_status\" = 'pending' and NEW.\"last_set_by\" = 'us' and NEW.\"desired_folder\" <> NEW.\"observed_folder\"\nBEGIN\n  UPDATE folder_state SET outstanding_account_id = (SELECT account_id FROM messages WHERE id = NEW.message_id)\n   WHERE id = NEW.id;\nEND;",
      "CREATE TRIGGER IF NOT EXISTS folder_state_outstanding_account_update AFTER UPDATE ON folder_state\n  WHEN NEW.\"reconcile_status\" = 'pending' and NEW.\"last_set_by\" = 'us' and NEW.\"desired_folder\" <> NEW.\"observed_folder\"\nBEGIN\n  UPDATE folder_state SET outstanding_account_id = (SELECT account_id FROM messages WHERE id = NEW.message_id)\n   WHERE id = NEW.id AND outstanding_account_id IS NOT (SELECT account_id FROM messages WHERE id = NEW.message_id);\nEND;",
      "CREATE INDEX IF NOT EXISTS \"folder_state_outstanding_idx\" ON \"folder_state\" (\"outstanding_account_id\", \"message_id\") WHERE \"reconcile_status\" = 'pending' and \"last_set_by\" = 'us' and \"desired_folder\" <> \"observed_folder\";",
      "UPDATE folder_state SET outstanding_account_id = (SELECT account_id FROM messages WHERE id = folder_state.message_id)\n WHERE outstanding_account_id IS NULL AND \"reconcile_status\" = 'pending' and \"last_set_by\" = 'us' and \"desired_folder\" <> \"observed_folder\";"
    ]
  },
  {
    "name": "0161_mailboxes_account_idx.sql",
    "statements": [
      "CREATE INDEX IF NOT EXISTS \"mailboxes_account_idx\" ON \"mailboxes\" (\"account_id\", \"id\");"
    ]
  },
  {
    "name": "0162_outbound_sends_offer_state.sql",
    "statements": [
      "ALTER TABLE \"outbound_sends\" ADD COLUMN \"offer_state\" text NOT NULL DEFAULT 'unknown';"
    ]
  },
  {
    "name": "0163_folder_state_fresh_intent.sql",
    "statements": [
      "CREATE TRIGGER IF NOT EXISTS folder_state_fresh_intent AFTER UPDATE OF desired_folder ON folder_state\n  WHEN NEW.\"desired_folder\" IS NOT OLD.\"desired_folder\"\nBEGIN\n  UPDATE folder_state SET attempts = 0, next_attempt_at = NULL, last_error_class = NULL\n   WHERE id = NEW.id AND (attempts <> 0 OR next_attempt_at IS NOT NULL OR last_error_class IS NOT NULL);\nEND;"
    ]
  },
  {
    "name": "0164_messages_server_missing.sql",
    "statements": [
      "ALTER TABLE \"messages\" ADD COLUMN \"server_missing_at\" integer;"
    ]
  },
  {
    "name": "0166_account_storage_facts.sql",
    "statements": [
      "ALTER TABLE \"account_storage\" ADD COLUMN \"recounted_at\" integer;",
      "ALTER TABLE \"account_storage\" ADD COLUMN \"recount_drift\" integer;",
      "ALTER TABLE \"account_storage\" ADD COLUMN \"husked_for_space\" integer NOT NULL DEFAULT 0 CONSTRAINT \"account_storage_husked_nonneg\" CHECK (\"husked_for_space\" >= 0);",
      "ALTER TABLE \"account_storage\" ADD COLUMN \"first_husked_at\" integer;",
      "ALTER TABLE \"account_storage\" ADD COLUMN \"last_husked_at\" integer;",
      "ALTER TABLE \"account_storage\" ADD COLUMN \"kept_from\" text;",
      "ALTER TABLE \"account_storage\" ADD COLUMN \"withheld_on_arrival\" integer NOT NULL DEFAULT 0;"
    ]
  },
  {
    "name": "0167_rules_refile.sql",
    "statements": [
      "ALTER TABLE \"rules\" ADD COLUMN \"refile_from\" text;",
      "ALTER TABLE \"rules\" ADD COLUMN \"refile_at\" integer;"
    ]
  },
  {
    "name": "0168_drafts_forward_parts.sql",
    "statements": [
      "ALTER TABLE \"drafts\" ADD COLUMN \"forward_parts\" text;"
    ]
  },
  {
    "name": "0169_mailboxes_organized_through.sql",
    "statements": [
      "ALTER TABLE \"mailboxes\" ADD COLUMN \"organized_through\" integer;",
      "ALTER TABLE \"mailboxes\" ADD COLUMN \"held_elsewhere_until\" integer;"
    ]
  },
  {
    "name": "0170_outbound_sent_copies.sql",
    "statements": [
      "CREATE TABLE IF NOT EXISTS \"outbound_sent_copies\" (\n  \"send_id\" text NOT NULL,\n  \"seq\" integer NOT NULL DEFAULT 0,\n  \"account_id\" text NOT NULL,\n  \"mailbox_id\" text NOT NULL,\n  \"raw_b64\" text NOT NULL,\n  \"attempts\" integer NOT NULL DEFAULT 0,\n  \"next_attempt_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  \"created_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  CONSTRAINT \"outbound_sent_copies_account_id_send_id_seq_pk\" PRIMARY KEY (\"account_id\", \"send_id\", \"seq\"),\n  CONSTRAINT \"outbound_sent_copies_send_account_fk\" FOREIGN KEY (\"send_id\", \"account_id\")\n    REFERENCES \"outbound_sends\" (\"id\", \"account_id\") ON DELETE CASCADE\n);"
    ]
  },
  {
    "name": "0171_messages_arrival_key.sql",
    "statements": [
      "DROP INDEX IF EXISTS \"messages_account_arrival_order_idx\";",
      "CREATE INDEX IF NOT EXISTS \"messages_account_arrival_key_idx\" ON \"messages\" (\"account_id\", (case when \"arrived_at\" is null then coalesce(\"date\", 0) when \"date\" is null then \"arrived_at\" when \"date\" <= \"arrived_at\" and \"arrived_at\" - \"date\" <= 172800000 then \"date\" else \"arrived_at\" end) DESC, \"id\" DESC) WHERE \"deleted_at\" IS NULL;"
    ]
  },
  {
    "name": "0172_html_words_backfill.sql",
    "statements": [
      "ALTER TABLE \"account_settings\" ADD COLUMN \"html_words_backfill_at\" integer;",
      "ALTER TABLE \"account_settings\" ADD COLUMN \"html_words_backfill_cursor\" text;"
    ]
  },
  {
    "name": "0173_device_header_words.sql",
    "statements": [
      "DROP TRIGGER IF EXISTS message_header_words_after_insert;",
      "DROP TRIGGER IF EXISTS message_header_words_after_update;",
      "DROP TRIGGER IF EXISTS message_header_words_after_delete;",
      "DROP TRIGGER IF EXISTS messages_header_words_after_delete;",
      "DROP TABLE IF EXISTS message_people_fts;",
      "DROP TABLE IF EXISTS message_files_fts;",
      "CREATE VIRTUAL TABLE message_people_fts USING fts5(\n  people,\n  content='',\n  contentless_delete=1,\n  tokenize='unicode61 remove_diacritics 2'\n);",
      "CREATE VIRTUAL TABLE message_files_fts USING fts5(\n  files,\n  content='',\n  contentless_delete=1,\n  tokenize='porter unicode61 remove_diacritics 2'\n);",
      "CREATE TRIGGER message_header_words_after_insert AFTER INSERT ON message_search BEGIN\n  DELETE FROM message_people_fts WHERE rowid = (SELECT rowid FROM messages WHERE id = new.message_id);\n  DELETE FROM message_files_fts WHERE rowid = (SELECT rowid FROM messages WHERE id = new.message_id);\n  INSERT INTO message_people_fts(rowid, people) SELECT rowid, people FROM (SELECT m.rowid AS rowid, substr(trim(\n      coalesce(m.from_name, '') || ' ' || m.from_address || ' ' ||\n      coalesce((SELECT group_concat(coalesce(json_extract(e.value, '$.name'), '') || ' ' || coalesce(json_extract(e.value, '$.address'), ''), ' ')\n        FROM json_each(CASE WHEN json_valid(m.to_addresses) THEN m.to_addresses ELSE '[]' END) e WHERE e.type = 'object'), '') || ' ' ||\n      coalesce((SELECT group_concat(coalesce(json_extract(e.value, '$.name'), '') || ' ' || coalesce(json_extract(e.value, '$.address'), ''), ' ')\n        FROM json_each(CASE WHEN json_valid(m.cc_addresses) THEN m.cc_addresses ELSE '[]' END) e WHERE e.type = 'object'), '')), 1, 16384) AS people\n    FROM messages m WHERE m.id = new.message_id) WHERE people <> '';\n  INSERT INTO message_files_fts(rowid, files) SELECT m.rowid, f.files FROM messages m,\n    (SELECT substr(group_concat(a.filename, ' '), 1, 16384) AS files FROM attachments a\n      WHERE a.account_id = new.account_id AND a.message_id = new.message_id AND a.filename IS NOT NULL) f\n    WHERE m.id = new.message_id AND f.files IS NOT NULL;\nEND;",
      "CREATE TRIGGER message_header_words_after_update AFTER UPDATE ON message_search BEGIN\n  DELETE FROM message_people_fts WHERE rowid IN (SELECT rowid FROM messages WHERE id IN (old.message_id, new.message_id));\n  DELETE FROM message_files_fts WHERE rowid IN (SELECT rowid FROM messages WHERE id IN (old.message_id, new.message_id));\n  INSERT INTO message_people_fts(rowid, people) SELECT rowid, people FROM (SELECT m.rowid AS rowid, substr(trim(\n      coalesce(m.from_name, '') || ' ' || m.from_address || ' ' ||\n      coalesce((SELECT group_concat(coalesce(json_extract(e.value, '$.name'), '') || ' ' || coalesce(json_extract(e.value, '$.address'), ''), ' ')\n        FROM json_each(CASE WHEN json_valid(m.to_addresses) THEN m.to_addresses ELSE '[]' END) e WHERE e.type = 'object'), '') || ' ' ||\n      coalesce((SELECT group_concat(coalesce(json_extract(e.value, '$.name'), '') || ' ' || coalesce(json_extract(e.value, '$.address'), ''), ' ')\n        FROM json_each(CASE WHEN json_valid(m.cc_addresses) THEN m.cc_addresses ELSE '[]' END) e WHERE e.type = 'object'), '')), 1, 16384) AS people\n    FROM messages m WHERE m.id = new.message_id) WHERE people <> '';\n  INSERT INTO message_files_fts(rowid, files) SELECT m.rowid, f.files FROM messages m,\n    (SELECT substr(group_concat(a.filename, ' '), 1, 16384) AS files FROM attachments a\n      WHERE a.account_id = new.account_id AND a.message_id = new.message_id AND a.filename IS NOT NULL) f\n    WHERE m.id = new.message_id AND f.files IS NOT NULL;\nEND;",
      "CREATE TRIGGER message_header_words_after_delete AFTER DELETE ON message_search BEGIN\n  DELETE FROM message_people_fts WHERE rowid = (SELECT rowid FROM messages WHERE id = old.message_id);\n  DELETE FROM message_files_fts WHERE rowid = (SELECT rowid FROM messages WHERE id = old.message_id);\nEND;",
      "CREATE TRIGGER messages_header_words_after_delete AFTER DELETE ON messages BEGIN\n  DELETE FROM message_people_fts WHERE rowid = old.rowid;\n  DELETE FROM message_files_fts WHERE rowid = old.rowid;\nEND;",
      "INSERT INTO message_people_fts(rowid, people) SELECT rowid, people FROM (SELECT m.rowid AS rowid, substr(trim(\n    coalesce(m.from_name, '') || ' ' || m.from_address || ' ' ||\n    coalesce((SELECT group_concat(coalesce(json_extract(e.value, '$.name'), '') || ' ' || coalesce(json_extract(e.value, '$.address'), ''), ' ')\n      FROM json_each(CASE WHEN json_valid(m.to_addresses) THEN m.to_addresses ELSE '[]' END) e WHERE e.type = 'object'), '') || ' ' ||\n    coalesce((SELECT group_concat(coalesce(json_extract(e.value, '$.name'), '') || ' ' || coalesce(json_extract(e.value, '$.address'), ''), ' ')\n      FROM json_each(CASE WHEN json_valid(m.cc_addresses) THEN m.cc_addresses ELSE '[]' END) e WHERE e.type = 'object'), '')), 1, 16384) AS people\n  FROM message_search s JOIN messages m ON m.id = s.message_id) WHERE people <> '';",
      "INSERT INTO message_files_fts(rowid, files) SELECT m.rowid, substr(group_concat(a.filename, ' '), 1, 16384)\n  FROM message_search s JOIN messages m ON m.id = s.message_id\n  JOIN attachments a ON a.account_id = s.account_id AND a.message_id = s.message_id\n  WHERE a.filename IS NOT NULL GROUP BY m.rowid;"
    ]
  },
  {
    "name": "0175_device_part_words.sql",
    "statements": [
      "DROP TRIGGER IF EXISTS messages_part_fts_after_insert;",
      "DROP TRIGGER IF EXISTS messages_part_fts_after_delete;",
      "DROP TRIGGER IF EXISTS messages_part_fts_after_update;",
      "DROP TRIGGER IF EXISTS message_bodies_part_fts_after_insert;",
      "DROP TRIGGER IF EXISTS message_bodies_part_fts_after_delete;",
      "DROP TRIGGER IF EXISTS message_bodies_part_fts_after_update;",
      "DROP TRIGGER IF EXISTS message_part_words_after_insert;",
      "DROP TRIGGER IF EXISTS message_part_words_after_update;",
      "DROP TRIGGER IF EXISTS message_part_words_after_delete;",
      "DROP TRIGGER IF EXISTS messages_part_words_after_delete;",
      "DROP TABLE IF EXISTS messages_part_fts;",
      "DROP TABLE IF EXISTS message_bodies_part_fts;",
      "DROP TABLE IF EXISTS message_files_part_fts;",
      "CREATE VIRTUAL TABLE messages_part_fts USING fts5(\n  subject, from_address,\n  content='messages',\n  content_rowid='rowid',\n  detail=none,\n  columnsize=0,\n  tokenize='unicode61 remove_diacritics 2'\n);",
      "CREATE VIRTUAL TABLE message_bodies_part_fts USING fts5(\n  text,\n  content='message_bodies',\n  content_rowid='rowid',\n  detail=none,\n  columnsize=0,\n  tokenize='unicode61 remove_diacritics 2'\n);",
      "CREATE VIRTUAL TABLE message_files_part_fts USING fts5(\n  files,\n  content='',\n  contentless_delete=1,\n  detail=none,\n  tokenize='unicode61 remove_diacritics 2'\n);",
      "CREATE TRIGGER messages_part_fts_after_insert AFTER INSERT ON messages BEGIN\n  INSERT INTO messages_part_fts(rowid, subject, from_address) VALUES (new.rowid, new.subject, new.from_address);\nEND;",
      "CREATE TRIGGER messages_part_fts_after_delete AFTER DELETE ON messages BEGIN\n  INSERT INTO messages_part_fts(messages_part_fts, rowid, subject, from_address) VALUES ('delete', old.rowid, old.subject, old.from_address);\nEND;",
      "CREATE TRIGGER messages_part_fts_after_update AFTER UPDATE OF subject, from_address ON messages BEGIN\n  INSERT INTO messages_part_fts(messages_part_fts, rowid, subject, from_address) VALUES ('delete', old.rowid, old.subject, old.from_address);\n  INSERT INTO messages_part_fts(rowid, subject, from_address) VALUES (new.rowid, new.subject, new.from_address);\nEND;",
      "CREATE TRIGGER message_bodies_part_fts_after_insert AFTER INSERT ON message_bodies BEGIN\n  INSERT INTO message_bodies_part_fts(rowid, text) VALUES (new.rowid, new.text);\nEND;",
      "CREATE TRIGGER message_bodies_part_fts_after_delete AFTER DELETE ON message_bodies BEGIN\n  INSERT INTO message_bodies_part_fts(message_bodies_part_fts, rowid, text) VALUES ('delete', old.rowid, old.text);\nEND;",
      "CREATE TRIGGER message_bodies_part_fts_after_update AFTER UPDATE OF text ON message_bodies BEGIN\n  INSERT INTO message_bodies_part_fts(message_bodies_part_fts, rowid, text) VALUES ('delete', old.rowid, old.text);\n  INSERT INTO message_bodies_part_fts(rowid, text) VALUES (new.rowid, new.text);\nEND;",
      "CREATE TRIGGER message_part_words_after_insert AFTER INSERT ON message_search BEGIN\n  DELETE FROM message_files_part_fts WHERE rowid = (SELECT rowid FROM messages WHERE id = new.message_id);\n  INSERT INTO message_files_part_fts(rowid, files) SELECT m.rowid, f.files FROM messages m,\n    (SELECT substr(group_concat(a.filename, ' '), 1, 16384) AS files FROM attachments a\n      WHERE a.account_id = new.account_id AND a.message_id = new.message_id AND a.filename IS NOT NULL) f\n    WHERE m.id = new.message_id AND f.files IS NOT NULL;\nEND;",
      "CREATE TRIGGER message_part_words_after_update AFTER UPDATE ON message_search BEGIN\n  DELETE FROM message_files_part_fts WHERE rowid IN (SELECT rowid FROM messages WHERE id IN (old.message_id, new.message_id));\n  INSERT INTO message_files_part_fts(rowid, files) SELECT m.rowid, f.files FROM messages m,\n    (SELECT substr(group_concat(a.filename, ' '), 1, 16384) AS files FROM attachments a\n      WHERE a.account_id = new.account_id AND a.message_id = new.message_id AND a.filename IS NOT NULL) f\n    WHERE m.id = new.message_id AND f.files IS NOT NULL;\nEND;",
      "CREATE TRIGGER message_part_words_after_delete AFTER DELETE ON message_search BEGIN\n  DELETE FROM message_files_part_fts WHERE rowid = (SELECT rowid FROM messages WHERE id = old.message_id);\nEND;",
      "CREATE TRIGGER messages_part_words_after_delete AFTER DELETE ON messages BEGIN\n  DELETE FROM message_files_part_fts WHERE rowid = old.rowid;\nEND;",
      "INSERT INTO messages_part_fts(messages_part_fts) VALUES('rebuild');",
      "INSERT INTO message_bodies_part_fts(message_bodies_part_fts) VALUES('rebuild');",
      "INSERT INTO message_files_part_fts(rowid, files) SELECT m.rowid, substr(group_concat(a.filename, ' '), 1, 16384)\n  FROM message_search s JOIN messages m ON m.id = s.message_id\n  JOIN attachments a ON a.account_id = s.account_id AND a.message_id = s.message_id\n  WHERE a.filename IS NOT NULL GROUP BY m.rowid;"
    ]
  },
  {
    "name": "0176_messages_unconfirmed_hold.sql",
    "statements": [
      "ALTER TABLE \"messages\" ADD COLUMN \"unconfirmed_hold\" integer;"
    ]
  },
  {
    "name": "0177_device_stopword_stems.sql",
    "statements": [
      "DROP TABLE IF EXISTS stopwords_fts;",
      "CREATE VIRTUAL TABLE stopwords_fts USING fts5(\n  words,\n  tokenize='porter unicode61 remove_diacritics 2'\n);",
      "INSERT INTO stopwords_fts(words) VALUES ('i me my myself we our ours ourselves you your yours yourself yourselves he him his himself she her hers herself it its itself they them their theirs themselves what which who whom this that these those am is are was were be been being have has had having do does did doing a an the and but if or because as until while of at by for with about against between into through during before after above below to from up down in out on off over under again further then once here there when where why how all any both each few more most other some such no nor not only own same so than too very s t can will just don should now');"
    ]
  },
  {
    "name": "0178_rule_removals.sql",
    "statements": [
      "CREATE TABLE IF NOT EXISTS \"rule_removals\" (\n  \"account_id\" text NOT NULL,\n  \"rule_key\" text NOT NULL,\n  \"kind\" text NOT NULL,\n  \"match\" text NOT NULL,\n  \"subject_contains\" text,\n  \"body_contains\" text,\n  \"removed_at\" integer NOT NULL,\n  \"removed_by\" text,\n  CONSTRAINT \"rule_removals_account_id_rule_key_pk\" PRIMARY KEY (\"account_id\", \"rule_key\")\n);"
    ]
  },
  {
    "name": "0179_scheduled_send_files.sql",
    "statements": [
      "ALTER TABLE \"drafts\" ADD COLUMN \"send_files\" integer NOT NULL DEFAULT 0;",
      "CREATE TABLE IF NOT EXISTS \"scheduled_send_files\" (\n  \"account_id\" text NOT NULL,\n  \"mailbox_id\" text NOT NULL,\n  \"draft_id\" text NOT NULL,\n  \"send_key\" text NOT NULL,\n  \"file_no\" integer NOT NULL,\n  \"seq\" integer NOT NULL DEFAULT 0,\n  \"filename\" text NOT NULL,\n  \"content_type\" text NOT NULL,\n  \"size_bytes\" integer NOT NULL,\n  \"content_sha256\" text NOT NULL,\n  \"raw_b64\" text NOT NULL,\n  \"created_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  CONSTRAINT \"scheduled_send_files_account_id_draft_id_file_no_seq_pk\" PRIMARY KEY (\"account_id\", \"draft_id\", \"file_no\", \"seq\"),\n  CONSTRAINT \"scheduled_send_files_sha256_hex\" CHECK (length(\"content_sha256\") = 64 AND \"content_sha256\" NOT GLOB '*[^0-9a-f]*')\n);"
    ]
  },
  {
    "name": "0180_scheduled_send_files_sealed.sql",
    "statements": [
      "ALTER TABLE \"scheduled_send_files\" ADD COLUMN \"dek_enc\" text;",
      "ALTER TABLE \"scheduled_send_files\" ADD COLUMN \"dek_key_version\" integer;"
    ]
  },
  {
    "name": "0181_reconcile_pending_queue.sql",
    "statements": [
      "CREATE TRIGGER IF NOT EXISTS folder_state_pending_account_insert AFTER INSERT ON folder_state\n  WHEN NEW.\"reconcile_status\" = 'pending' and not (NEW.\"last_set_by\" = 'us' and NEW.\"desired_folder\" <> NEW.\"observed_folder\")\nBEGIN\n  UPDATE folder_state SET outstanding_account_id = (SELECT account_id FROM messages WHERE id = NEW.message_id)\n   WHERE id = NEW.id;\nEND;",
      "CREATE TRIGGER IF NOT EXISTS folder_state_pending_account_update AFTER UPDATE ON folder_state\n  WHEN NEW.\"reconcile_status\" = 'pending' and not (NEW.\"last_set_by\" = 'us' and NEW.\"desired_folder\" <> NEW.\"observed_folder\")\nBEGIN\n  UPDATE folder_state SET outstanding_account_id = (SELECT account_id FROM messages WHERE id = NEW.message_id)\n   WHERE id = NEW.id AND outstanding_account_id IS NOT (SELECT account_id FROM messages WHERE id = NEW.message_id);\nEND;",
      "UPDATE folder_state SET outstanding_account_id = (SELECT account_id FROM messages WHERE id = folder_state.message_id)\n WHERE \"reconcile_status\" = 'pending' AND outstanding_account_id IS NOT (SELECT account_id FROM messages WHERE id = folder_state.message_id);",
      "CREATE INDEX IF NOT EXISTS \"folder_state_pending_queue_idx\" ON \"folder_state\" (\"outstanding_account_id\", \"updated_at\", \"message_id\") WHERE \"reconcile_status\" = 'pending';",
      "ALTER TABLE \"flag_state\" ADD COLUMN \"pending_account_id\" text;",
      "CREATE TRIGGER IF NOT EXISTS flag_state_pending_account_insert AFTER INSERT ON flag_state\n  WHEN NEW.\"reconcile_status\" = 'pending'\nBEGIN\n  UPDATE flag_state SET pending_account_id = (SELECT account_id FROM messages WHERE id = NEW.message_id)\n   WHERE id = NEW.id;\nEND;",
      "CREATE TRIGGER IF NOT EXISTS flag_state_pending_account_update AFTER UPDATE ON flag_state\n  WHEN NEW.\"reconcile_status\" = 'pending'\nBEGIN\n  UPDATE flag_state SET pending_account_id = (SELECT account_id FROM messages WHERE id = NEW.message_id)\n   WHERE id = NEW.id AND pending_account_id IS NOT (SELECT account_id FROM messages WHERE id = NEW.message_id);\nEND;",
      "UPDATE flag_state SET pending_account_id = (SELECT account_id FROM messages WHERE id = flag_state.message_id)\n WHERE \"reconcile_status\" = 'pending' AND pending_account_id IS NOT (SELECT account_id FROM messages WHERE id = flag_state.message_id);",
      "CREATE INDEX IF NOT EXISTS \"flag_state_pending_queue_idx\" ON \"flag_state\" (\"pending_account_id\", \"updated_at\", \"message_id\") WHERE \"reconcile_status\" = 'pending';"
    ]
  },
  {
    "name": "0182_mailboxes_legacy_news_clean.sql",
    "statements": [
      "ALTER TABLE \"mailboxes\" ADD COLUMN \"legacy_news_clean_at\" integer;"
    ]
  },
  {
    "name": "0183_outbound_sent_copies_staged_parts.sql",
    "statements": [
      "ALTER TABLE \"outbound_sent_copies\" ADD COLUMN \"staged_parts\" text;",
      "ALTER TABLE \"outbound_sent_copies\" ADD COLUMN \"files_until\" integer;",
      "ALTER TABLE \"outbound_sent_copies\" ADD COLUMN \"files_next_attempt_at\" integer;"
    ]
  },
  {
    "name": "0184_account_settings_impersonation_filing.sql",
    "statements": [
      "ALTER TABLE \"account_settings\" ADD COLUMN \"impersonation_filing_off_at\" integer;"
    ]
  },
  {
    "name": "0200_search_one_generation.sql",
    "statements": [
      "CREATE INDEX \"messages_account_mailbox_idx\" ON \"messages\" (\"account_id\", \"mailbox_id\");",
      "DROP INDEX \"messages_account_mailbox_unread_idx\";"
    ]
  },
  {
    "name": "0201_account_on_borrowers.sql",
    "statements": [
      "ALTER TABLE \"message_bodies\" ADD COLUMN \"account_id\" text;",
      "UPDATE \"message_bodies\" SET \"account_id\" = (SELECT m.\"account_id\" FROM \"messages\" m WHERE m.\"id\" = \"message_bodies\".\"message_id\");",
      "DROP TRIGGER \"folder_state_outstanding_account_insert\";",
      "DROP TRIGGER \"folder_state_outstanding_account_update\";",
      "DROP TRIGGER \"folder_state_pending_account_insert\";",
      "DROP TRIGGER \"folder_state_pending_account_update\";",
      "DROP TRIGGER \"flag_state_pending_account_insert\";",
      "DROP TRIGGER \"flag_state_pending_account_update\";",
      "ALTER TABLE \"folder_state\" ADD COLUMN \"account_id\" text;",
      "UPDATE \"folder_state\" SET \"account_id\" = (SELECT m.\"account_id\" FROM \"messages\" m WHERE m.\"id\" = \"folder_state\".\"message_id\");",
      "DROP INDEX \"folder_state_outstanding_idx\";",
      "DROP INDEX \"folder_state_pending_queue_idx\";",
      "CREATE INDEX \"folder_state_outstanding_idx\" ON \"folder_state\" (\"account_id\", \"message_id\") WHERE \"reconcile_status\" = 'pending' and \"last_set_by\" = 'us' and \"desired_folder\" <> \"observed_folder\";",
      "CREATE INDEX \"folder_state_pending_queue_idx\" ON \"folder_state\" (\"account_id\", \"updated_at\", \"message_id\") WHERE \"reconcile_status\" = 'pending';",
      "ALTER TABLE \"folder_state\" DROP COLUMN \"outstanding_account_id\";",
      "ALTER TABLE \"folder_state\" DROP COLUMN \"screener_floor_version\";",
      "ALTER TABLE \"flag_state\" ADD COLUMN \"account_id\" text;",
      "UPDATE \"flag_state\" SET \"account_id\" = (SELECT m.\"account_id\" FROM \"messages\" m WHERE m.\"id\" = \"flag_state\".\"message_id\");",
      "DROP INDEX \"flag_state_pending_queue_idx\";",
      "CREATE INDEX \"flag_state_pending_queue_idx\" ON \"flag_state\" (\"account_id\", \"updated_at\", \"message_id\") WHERE \"reconcile_status\" = 'pending';",
      "ALTER TABLE \"flag_state\" DROP COLUMN \"pending_account_id\";",
      "ALTER TABLE \"mailbox_credentials\" ADD COLUMN \"account_id\" text;",
      "UPDATE \"mailbox_credentials\" SET \"account_id\" = (SELECT b.\"account_id\" FROM \"mailboxes\" b WHERE b.\"id\" = \"mailbox_credentials\".\"mailbox_id\");",
      "ALTER TABLE \"mailbox_folders\" ADD COLUMN \"account_id\" text;",
      "UPDATE \"mailbox_folders\" SET \"account_id\" = (SELECT b.\"account_id\" FROM \"mailboxes\" b WHERE b.\"id\" = \"mailbox_folders\".\"mailbox_id\");",
      "ALTER TABLE \"pairing_tokens\" ADD COLUMN \"account_id\" text;",
      "UPDATE \"pairing_tokens\" SET \"account_id\" = (SELECT u.\"account_id\" FROM \"users\" u WHERE u.\"id\" = \"pairing_tokens\".\"created_by_user_id\");"
    ]
  },
  {
    "name": "0202_retired.sql",
    "statements": [
      "DROP TABLE \"away_responder_sent\";",
      "ALTER TABLE \"account_settings\" DROP COLUMN \"screener_auto_apply_at\";",
      "DROP INDEX \"learning_signals_account_idx\";",
      "DROP INDEX \"rules_account_match_key_idx\";"
    ]
  },
  {
    "name": "0203_pass_progress.sql",
    "statements": [
      "CREATE TABLE \"pass_progress\" (\n  \"account_id\" text NOT NULL,\n  \"job\" text NOT NULL,\n  \"subject_id\" text NOT NULL,\n  \"requested_at\" integer,\n  \"started_at\" integer,\n  \"done_at\" integer,\n  \"cursor\" text,\n  \"updated_at\" integer NOT NULL DEFAULT (cast(unixepoch('subsec') * 1000 as integer)),\n  PRIMARY KEY (\"account_id\", \"job\", \"subject_id\")\n);",
      "INSERT INTO \"pass_progress\" (\"account_id\", \"job\", \"subject_id\", \"started_at\", \"done_at\", \"cursor\")\nSELECT \"account_id\", 'kickstart', \"id\", NULL, \"kickstart_at\", NULL FROM \"mailboxes\" WHERE \"kickstart_at\" IS NOT NULL\nUNION ALL SELECT \"account_id\", 'sensitive_rescreen', \"id\", \"sensitive_rescreen_started_at\", \"sensitive_rescreen_at\", \"sensitive_rescreen_cursor\" FROM \"mailboxes\"\n WHERE \"sensitive_rescreen_at\" IS NOT NULL OR \"sensitive_rescreen_started_at\" IS NOT NULL OR \"sensitive_rescreen_cursor\" IS NOT NULL\nUNION ALL SELECT \"account_id\", 'sensitive_fp_backfill', \"id\", NULL, \"sensitive_fp_backfill_at\", NULL FROM \"mailboxes\" WHERE \"sensitive_fp_backfill_at\" IS NOT NULL\nUNION ALL SELECT \"account_id\", 'news_repair', \"id\", NULL, \"legacy_news_clean_at\", NULL FROM \"mailboxes\" WHERE \"legacy_news_clean_at\" IS NOT NULL;",
      "INSERT INTO \"pass_progress\" (\"account_id\", \"job\", \"subject_id\", \"requested_at\", \"done_at\", \"cursor\")\nSELECT \"account_id\", 'ohbox_tidy', \"account_id\", \"ohbox_tidy_requested_at\", \"ohbox_tidy_done_at\", \"ohbox_tidy_cursor\" FROM \"account_settings\"\n WHERE \"ohbox_tidy_requested_at\" IS NOT NULL OR \"ohbox_tidy_done_at\" IS NOT NULL OR \"ohbox_tidy_cursor\" IS NOT NULL\nUNION ALL SELECT \"account_id\", 'gate_release', \"account_id\", NULL, \"gate_release_done_at\", NULL FROM \"account_settings\" WHERE \"gate_release_done_at\" IS NOT NULL\nUNION ALL SELECT \"account_id\", 'search_index_backfill', \"account_id\", NULL, \"search_index_built_at\", NULL FROM \"account_settings\" WHERE \"search_index_built_at\" IS NOT NULL\nUNION ALL SELECT \"account_id\", 'list_address_backfill', \"account_id\", NULL, \"list_addresses_scanned_at\", NULL FROM \"account_settings\" WHERE \"list_addresses_scanned_at\" IS NOT NULL\nUNION ALL SELECT \"account_id\", 'html_words_backfill', \"account_id\", NULL, \"html_words_backfill_at\", \"html_words_backfill_cursor\" FROM \"account_settings\"\n WHERE \"html_words_backfill_at\" IS NOT NULL OR \"html_words_backfill_cursor\" IS NOT NULL;",
      "ALTER TABLE \"mailboxes\" DROP COLUMN \"kickstart_at\";",
      "ALTER TABLE \"mailboxes\" DROP COLUMN \"sensitive_rescreen_at\";",
      "ALTER TABLE \"mailboxes\" DROP COLUMN \"sensitive_rescreen_cursor\";",
      "ALTER TABLE \"mailboxes\" DROP COLUMN \"sensitive_rescreen_started_at\";",
      "ALTER TABLE \"mailboxes\" DROP COLUMN \"sensitive_fp_backfill_at\";",
      "ALTER TABLE \"mailboxes\" DROP COLUMN \"legacy_news_clean_at\";",
      "ALTER TABLE \"account_settings\" DROP COLUMN \"ohbox_tidy_requested_at\";",
      "ALTER TABLE \"account_settings\" DROP COLUMN \"ohbox_tidy_done_at\";",
      "ALTER TABLE \"account_settings\" DROP COLUMN \"ohbox_tidy_cursor\";",
      "ALTER TABLE \"account_settings\" DROP COLUMN \"gate_release_done_at\";",
      "ALTER TABLE \"account_settings\" DROP COLUMN \"search_index_built_at\";",
      "ALTER TABLE \"account_settings\" DROP COLUMN \"list_addresses_scanned_at\";",
      "ALTER TABLE \"account_settings\" DROP COLUMN \"html_words_backfill_at\";",
      "ALTER TABLE \"account_settings\" DROP COLUMN \"html_words_backfill_cursor\";"
    ]
  },
  {
    "name": "0204_message_invitations.sql",
    "statements": [
      "CREATE TABLE \"message_invitations\" (\n  \"account_id\" text NOT NULL,\n  \"message_id\" text NOT NULL REFERENCES \"messages\"(\"id\") ON DELETE CASCADE,\n  \"mailbox_id\" text NOT NULL,\n  \"uid\" text NOT NULL,\n  \"recurrence_id\" text NOT NULL DEFAULT '',\n  \"sequence\" integer NOT NULL DEFAULT 0,\n  \"method\" text NOT NULL,\n  \"start_raw\" text,\n  \"starts_at\" integer,\n  \"organizer\" text,\n  \"invited_address\" text,\n  \"answer\" text,\n  \"answered_at\" integer,\n  \"stamped_at\" integer,\n  \"created_at\" integer NOT NULL DEFAULT (cast(unixepoch('subsec') * 1000 as integer)),\n  PRIMARY KEY (\"account_id\", \"message_id\")\n);",
      "CREATE INDEX \"message_invitations_account_uid_idx\" ON \"message_invitations\" (\"account_id\", \"uid\", \"recurrence_id\");"
    ]
  },
  {
    "name": "0206_device_unique_indexes.sql",
    "statements": [
      "DROP INDEX \"mailboxes_id_account_uq\";",
      "DROP INDEX \"messages_id_account_uq\";",
      "DROP INDEX \"threads_id_account_uq\";",
      "DROP INDEX \"contacts_id_account_uq\";",
      "DROP INDEX \"tags_id_account_uq\";",
      "DROP INDEX \"drafts_id_account_uq\";",
      "DROP INDEX \"routing_decisions_id_account_uq\";",
      "DROP INDEX \"rules_id_account_uq\";",
      "DROP INDEX \"workflows_id_account_uq\";",
      "DROP INDEX \"users_id_account_uq\";",
      "DROP INDEX \"devices_id_account_uq\";",
      "DROP INDEX \"sessions_id_account_uq\";",
      "DROP INDEX \"mailbox_folders_id_mailbox_uq\";"
    ]
  },
  {
    "name": "0209_app_handoff.sql",
    "statements": [
      "ALTER TABLE \"pairing_tokens\" ADD COLUMN \"challenge_hash\" text;",
      "ALTER TABLE \"pairing_tokens\" ADD COLUMN \"handoff_from_device_id\" text;",
      "ALTER TABLE \"devices\" ADD COLUMN \"handed_off_from\" text;"
    ]
  },
  {
    "name": "0210_account_settings_subject_heading.sql",
    "statements": [
      "ALTER TABLE \"account_settings\" ADD COLUMN \"subject_heading\" text;",
      "ALTER TABLE \"account_settings\" ADD COLUMN \"subject_heading_at\" integer;"
    ]
  },
  {
    "name": "0212_devices_revoked_at.sql",
    "statements": [
      "ALTER TABLE \"devices\" ADD COLUMN \"revoked_at\" integer;"
    ]
  },
  {
    "name": "0214_invitation_proposals.sql",
    "statements": [
      "ALTER TABLE \"message_invitations\" ADD COLUMN \"proposal\" text;"
    ]
  },
  {
    "name": "0218_account_settings_draft_replies.sql",
    "statements": [
      "ALTER TABLE \"account_settings\" ADD COLUMN \"draft_replies\" integer NOT NULL DEFAULT 1;"
    ]
  },
  {
    "name": "0219_hosted_invitation_details.sql",
    "statements": [
      "ALTER TABLE \"message_invitations\" ADD COLUMN \"hosted_details\" text;"
    ]
  },
  {
    "name": "0221_screener_acknowledgements.sql",
    "statements": [
      "ALTER TABLE \"account_settings\" ADD COLUMN \"screener_acknowledgements\" integer NOT NULL DEFAULT 0;"
    ]
  },
  {
    "name": "0222_screener_learning.sql",
    "statements": [
      "CREATE UNIQUE INDEX \"mailboxes_id_account_uq\" ON \"mailboxes\" (\"id\", \"account_id\");",
      "CREATE TABLE \"screener_learning\" (\n  \"mailbox_id\" text PRIMARY KEY NOT NULL,\n  \"account_id\" text NOT NULL,\n  \"data\" text NOT NULL,\n  CONSTRAINT \"screener_learning_mailbox_account_fk\"\n    FOREIGN KEY (\"mailbox_id\", \"account_id\") REFERENCES \"mailboxes\" (\"id\", \"account_id\") ON DELETE CASCADE\n);",
      "CREATE INDEX \"screener_learning_account_idx\" ON \"screener_learning\" (\"account_id\");",
      "ALTER TABLE \"routing_decisions\" ADD COLUMN \"screener_topic\" text;"
    ]
  },
  {
    "name": "0228_imap_scan_cursor.sql",
    "statements": [
      "ALTER TABLE \"mailbox_folders\" ADD COLUMN \"scan_next_uid\" integer;",
      "ALTER TABLE \"mailbox_folders\" ADD COLUMN \"scan_reset_after\" text;"
    ]
  },
  {
    "name": "0233_account_erasure_progress.sql",
    "statements": [
      "ALTER TABLE \"accounts\" ADD COLUMN \"erasure_progress\" TEXT;"
    ]
  },
  {
    "name": "0234_draft_forward_sources.sql",
    "statements": [
      "ALTER TABLE \"drafts\" ADD COLUMN \"forward_sources\" TEXT;"
    ]
  },
  {
    "name": "0235_draft_reply_alternate.sql",
    "statements": [
      "ALTER TABLE \"drafts\" ADD COLUMN \"reply_alternate\" TEXT;"
    ]
  },
  {
    "name": "0236_draft_attachment_names.sql",
    "statements": [
      "ALTER TABLE \"drafts\" ADD COLUMN \"attachment_names\" TEXT;"
    ]
  },
  {
    "name": "0237_rule_automatic_provenance.sql",
    "statements": [
      "ALTER TABLE \"rules\" ADD COLUMN \"by_ohmail\" integer;"
    ]
  },
  {
    "name": "0242_outbound_sent_bcc.sql",
    "statements": [
      "ALTER TABLE \"outbound_sends\" ADD COLUMN \"sent_bcc\" text;"
    ]
  },
  {
    "name": "0243_rule_admitted_thread.sql",
    "statements": [
      "ALTER TABLE \"rules\" ADD COLUMN \"admitted_thread_id\" text;",
      "CREATE INDEX IF NOT EXISTS \"audit_log_account_action_thread_idx\" ON \"audit_log\" (\"account_id\", \"action\", (\"payload\" ->> 'threadId'));",
      "CREATE INDEX IF NOT EXISTS \"rules_account_admitted_thread_idx\" ON \"rules\" (\"account_id\", \"admitted_thread_id\") WHERE \"admitted_thread_id\" IS NOT NULL;",
      "ALTER TABLE \"folder_state\" ADD COLUMN \"admission_thread_id\" text;",
      "ALTER TABLE \"folder_state\" ADD COLUMN \"admission_rule_id\" text;",
      "CREATE INDEX IF NOT EXISTS \"folder_state_open_admission_thread_idx\" ON \"folder_state\" (\"account_id\", \"admission_thread_id\", \"message_id\") WHERE \"admission_thread_id\" IS NOT NULL AND \"desired_folder\" = 'INBOX' AND \"last_set_by\" = 'us' AND \"decided_at\" IS NULL;",
      "CREATE INDEX IF NOT EXISTS \"folder_state_open_admission_rule_idx\" ON \"folder_state\" (\"account_id\", \"admission_rule_id\", \"message_id\") WHERE \"admission_rule_id\" IS NOT NULL AND \"desired_folder\" = 'INBOX' AND \"last_set_by\" = 'us' AND \"decided_at\" IS NULL;",
      "CREATE INDEX IF NOT EXISTS \"audit_log_account_action_letter_idx\" ON \"audit_log\" (\"account_id\", \"action\", (\"payload\" ->> 'messageId'));"
    ]
  },
  {
    "name": "0244_remote_content_published.sql",
    "statements": [
      "ALTER TABLE \"message_bodies\" ADD COLUMN \"remote_content_published\" integer NOT NULL DEFAULT 0;"
    ]
  },
  {
    "name": "0246_organizer_folder_block.sql",
    "statements": [
      "ALTER TABLE \"mailboxes\" ADD COLUMN \"organizer_folder_block_since\" integer;"
    ]
  },
  {
    "name": "0247_rule_route_age.sql",
    "statements": [
      "ALTER TABLE \"rules\" ADD COLUMN \"route_updated_at\" integer;"
    ]
  },
  {
    "name": "0248_storage_blocked_cap.sql",
    "statements": [
      "ALTER TABLE \"account_storage\" ADD COLUMN \"blocked_at_cap\" integer;"
    ]
  },
  {
    "name": "0249_needs_action.sql",
    "statements": [
      "ALTER TABLE \"account_settings\" ADD COLUMN \"needs_action_at\" integer;",
      "CREATE TABLE \"needs_action_letters\" (\n  \"message_id\" text PRIMARY KEY NOT NULL REFERENCES \"messages\"(\"id\") ON DELETE CASCADE,\n  \"account_id\" text NOT NULL,\n  \"domain\" text NOT NULL,\n  \"verdict\" text NOT NULL,\n  \"reason\" text,\n  \"deadline\" text,\n  \"outcome\" text,\n  \"place\" text,\n  \"opened_at\" integer,\n  \"attempts\" integer NOT NULL DEFAULT 0,\n  \"checked_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  \"resolved_at\" integer,\n  CONSTRAINT \"needs_action_letters_verdict_check\" CHECK (\"verdict\" IN ('pending', 'yes', 'no', 'skipped')),\n  CONSTRAINT \"needs_action_letters_outcome_check\" CHECK (\"outcome\" IS NULL OR \"outcome\" IN ('done', 'not_action', 'off', 'moved')),\n  CONSTRAINT \"needs_action_letters_reason_length\" CHECK (\"reason\" IS NULL OR length(\"reason\") <= 200),\n  CONSTRAINT \"needs_action_letters_deadline_length\" CHECK (\"deadline\" IS NULL OR length(\"deadline\") <= 10),\n  CONSTRAINT \"needs_action_letters_place_length\" CHECK (\"place\" IS NULL OR length(\"place\") <= 200)\n);",
      "CREATE INDEX \"needs_action_letters_account_domain_idx\" ON \"needs_action_letters\" (\"account_id\", \"domain\", \"resolved_at\");",
      "CREATE TABLE \"needs_action_exclusions\" (\n  \"account_id\" text NOT NULL,\n  \"value\" text NOT NULL,\n  \"learned\" integer NOT NULL DEFAULT false,\n  \"learned_by\" text,\n  \"created_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  PRIMARY KEY (\"account_id\", \"value\"),\n  CONSTRAINT \"needs_action_exclusions_value_length\" CHECK (length(\"value\") BETWEEN 1 AND 254)\n);"
    ]
  },
  {
    "name": "0250_needs_action_matter.sql",
    "statements": [
      "ALTER TABLE \"account_settings\" ADD COLUMN \"needs_action_screened_at\" integer;",
      "ALTER TABLE \"needs_action_letters\" ADD COLUMN \"matter\" text\n  CONSTRAINT \"needs_action_letters_matter_length\" CHECK (\"matter\" IS NULL OR length(\"matter\") <= 400);",
      "ALTER TABLE \"needs_action_letters\" ADD COLUMN \"signature\" text\n  CONSTRAINT \"needs_action_letters_signature_length\" CHECK (\"signature\" IS NULL OR length(\"signature\") <= 2000);",
      "CREATE INDEX \"needs_action_letters_account_matter_idx\" ON \"needs_action_letters\" (\"account_id\", \"matter\");"
    ]
  },
  {
    "name": "0251_needs_action_off.sql",
    "statements": [
      "ALTER TABLE \"account_settings\" ADD COLUMN \"needs_action_off\" text;"
    ]
  },
  {
    "name": "0252_send_recovery.sql",
    "statements": [
      "ALTER TABLE \"outbound_sends\" ADD COLUMN \"held_at\" integer;",
      "ALTER TABLE \"outbound_sends\" ADD COLUMN \"rechecked_at\" integer;"
    ]
  },
  {
    "name": "0253_account_preferences.sql",
    "statements": [
      "ALTER TABLE \"account_settings\" ADD COLUMN \"ui_preferences\" text;"
    ]
  },
  {
    "name": "0254_message_thread_citations.sql",
    "statements": [
      "CREATE TABLE \"message_thread_citations\" (\n  \"account_id\" text NOT NULL,\n  \"message_id\" text NOT NULL REFERENCES \"messages\" (\"id\") ON DELETE CASCADE,\n  \"cited_id\" text COLLATE BINARY NOT NULL,\n  \"priority\" integer NOT NULL,\n  CONSTRAINT \"message_thread_citations_pk\" PRIMARY KEY (\"account_id\", \"cited_id\", \"message_id\"),\n  CONSTRAINT \"message_thread_citations_length\" CHECK (length(CAST(\"cited_id\" AS blob)) BETWEEN 1 AND 998)\n);",
      "CREATE UNIQUE INDEX \"message_thread_citations_order_uq\" ON \"message_thread_citations\" (\"message_id\", \"priority\");"
    ]
  },
  {
    "name": "0255_inbox_checked_at.sql",
    "statements": [
      "ALTER TABLE \"mailboxes\" ADD COLUMN \"inbox_checked_at\" integer;"
    ]
  },
  {
    "name": "0256_fault_reports.sql",
    "statements": [
      "ALTER TABLE \"account_settings\" ADD COLUMN \"fault_reports_at\" integer;",
      "ALTER TABLE \"account_settings\" ADD COLUMN \"fault_reports_asked_at\" integer;"
    ]
  },
  {
    "name": "0257_draft_files.sql",
    "statements": [
      "CREATE TABLE IF NOT EXISTS \"draft_files\" (\n  \"account_id\" text NOT NULL,\n  \"id\" text NOT NULL,\n  \"draft_id\" text NOT NULL,\n  \"filename\" text NOT NULL,\n  \"content_type\" text NOT NULL,\n  \"size_bytes\" integer NOT NULL,\n  \"content_sha256\" text NOT NULL,\n  \"pieces\" integer NOT NULL,\n  \"received\" integer NOT NULL DEFAULT 0,\n  \"dek_enc\" text,\n  \"dek_key_version\" integer,\n  \"ready_at\" integer,\n  \"expires_at\" integer NOT NULL,\n  \"created_at\" integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),\n  CONSTRAINT \"draft_files_account_id_id_pk\" PRIMARY KEY (\"account_id\", \"id\"),\n  CONSTRAINT \"draft_files_sha256_hex\" CHECK (length(\"content_sha256\") = 64 AND \"content_sha256\" NOT GLOB '*[^0-9a-f]*'),\n  CONSTRAINT \"draft_files_received_in_order\" CHECK (\"received\" >= 0 AND \"received\" <= \"pieces\"),\n  CONSTRAINT \"draft_files_key_together\" CHECK ((\"dek_enc\" IS NULL) = (\"dek_key_version\" IS NULL))\n);",
      "CREATE INDEX IF NOT EXISTS \"draft_files_account_draft_idx\" ON \"draft_files\" (\"account_id\", \"draft_id\");",
      "CREATE INDEX IF NOT EXISTS \"draft_files_expires_idx\" ON \"draft_files\" (\"expires_at\");"
    ]
  },
  {
    "name": "0258_draft_saved_by.sql",
    "statements": [
      "ALTER TABLE \"drafts\" ADD COLUMN \"saved_by\" text;"
    ]
  },
  {
    "name": "0259_mailbox_sender_name_decided.sql",
    "statements": [
      "ALTER TABLE \"mailboxes\" ADD COLUMN \"sender_name_decided_at\" integer;",
      "ALTER TABLE \"drafts\" ADD COLUMN \"send_name\" text;"
    ]
  },
  {
    "name": "0260_draft_send_clock.sql",
    "statements": [
      "ALTER TABLE \"drafts\" ADD COLUMN \"send_clock\" text;"
    ]
  }
] as const;
