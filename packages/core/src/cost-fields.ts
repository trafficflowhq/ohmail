// Only these labels may appear in worker cost logs. No arbitrary map keys or child logger fields.
export const workerCostReasons = [
  "doorbell.floor",
  "doorbell.signal",
  "heartbeat.verify",
  "heartbeat.pulse",
  "roster.timer",
  "roster.request",
  "alert",
  "screener.sample",
  "calendar.bell",
  "calendar.turn",
  "cycle.overhead",
  "cycle.visit_read",
  "cycle.visit.inbox",
  "cycle.visit.full",
  "cycle.visit.arrival",
  "cycle.visit.import",
  "cycle.lease_gate",
  "cycle.stamp",
  "attach",
  "presence",
  "push_wake",
  "api_cron",
  "signal_poll",
  "unattributed",
  "tail.mailbox_erasure",
  "tail.screener_suggest_owed",
  "tail.bubble_up",
  "tail.workflow",
  "tail.routing_approval_expiry",
  "tail.gate_release",
  "tail.sender_check_backfill",
  "tail.list_address_backfill",
  "tail.screener_impersonation",
  "tail.act_admission_retire",
  "tail.rule_retro",
  "tail.gap_catchup",
  "tail.ohbox_tidy",
  "tail.thread_join_heal",
  "tail.inbound_quiet",
  "tail.away_reply_flag_redeliver",
  "tail.storage_evict",
  "tail.storage_stats",
  "tail.screener_correspondent_retro",
  "tail.screener_auto_suggest",
  "tail.screener_auto_act",
  "tail.needs_action",
  "tail.html_words_backfill",
  "tail.search_index_backfill",
  "tail.gone_letter_tidy",
  "tail.global_maintenance",
] as const;
export const workerCostVerbs = (
  "CAPABILITY ID ENABLE STARTTLS AUTHENTICATE LOGIN COMPRESS NAMESPACE LIST LSUB STATUS " +
  "SELECT EXAMINE FETCH STORE SEARCH MOVE COPY EXPUNGE APPEND CREATE DELETE RENAME SUBSCRIBE UNSUBSCRIBE " +
  "IDLE DONE CLOSE UNSELECT CHECK NOOP LOGOUT GETQUOTAROOT GETQUOTA"
).split(" ");

const classes = "begin commit rollback binding select insert update delete other".split(" ");
export const workerCostWakes = [
  "timer.poll",
  "idle.arrival",
  "status.probe",
  "history.timer",
  "doorbell.signal",
  "doorbell.floor",
  "tail.wake_account",
  "roster.attach",
  "roster.request",
  "import.timer",
  "folder.notify",
] as const;
/**
 * The folder watch's counts (`TF_FOLDER_WATCH`), present only while it is shadow or on.
 * `folder_watch_live` (open connections) and `folder_watch_skipped` (mailboxes the per-process cap
 * turned away) are the state at the window's end; the rest count events in the window.
 */
export const workerFolderWatchFields = (
  "folder_watch_live folder_watch_skipped folder_watch_opened folder_watch_closed folder_watch_failed folder_watch_refused folder_watch_unsupported " +
  "folder_watch_commands folder_notices folder_ignored folder_same folder_arrivals folder_echoes folder_changes folder_capped folder_wakes"
).split(" ");
/**
 * What the folder skip (`TF_FOLDER_SKIP`) decided for the folders of large mailboxes, by provider
 * family. `same` would have stayed closed (shadow), `skipped` did, `due` was the same and read for
 * its turn; `missed` is a change the short cut would have hidden, `raced` one the server states by the
 * end of the visit and `unresolved` one that cannot be told apart from another; the rest say why a
 * folder was opened. Absent while the switch is off.
 */
export const workerFolderSkipFields =
  "same skipped due raced missed unresolved unswept renumbered arrivals changed count unstated".split(" ");
const families = ["gmail", "microsoft", "icloud", "gmx_other", "other"];
const totals = (
  "mail_signals light agree_quiet agree_quiet_mailboxes eligible_dovecot agree_busy unsupported_turns shard statements transactions commands floor_found_unsignalled opened reconnects socketPeak poolPeak " +
  "poolWaitMs idleMs attachedMs elapsedMs cpuUs rssKiB"
).split(" ").concat(workerFolderWatchFields);

function numbers(source: unknown, labels: readonly string[]) {
  const values: Record<string, number> = {};
  if (source && typeof source === "object") {
    for (const label of labels) {
      const n = (source as Record<string, unknown>)[label];
      if (typeof n === "number" && Number.isSafeInteger(n) && n >= 0) values[label] = n;
    }
  }
  return values;
}

export function costFields(fields: Record<string, unknown>) {
  const reasons: Record<string, Record<string, number>> = {};
  if (fields.reasons && typeof fields.reasons === "object") {
    for (const reason of workerCostReasons) {
      const counts = numbers((fields.reasons as Record<string, unknown>)[reason], classes);
      if (Object.keys(counts).length) reasons[reason] = counts;
    }
  }
  const capabilities: Record<string, Record<string, number>> = {};
  if (fields.capabilities && typeof fields.capabilities === "object") {
    for (const family of ["all", ...families]) {
      capabilities[family] = numbers((fields.capabilities as Record<string, unknown>)[family], [
        "mailboxes",
        "idle",
        "condstore",
        "qresync",
        "listStatus",
        "listStatusAndCondstore",
        "notify",
      ]);
    }
  }
  const large: Record<string, Record<string, number>> = {};
  if (fields.large_mailbox_folders && typeof fields.large_mailbox_folders === "object") {
    for (const family of families) {
      const counts = numbers((fields.large_mailbox_folders as Record<string, unknown>)[family], workerFolderSkipFields);
      if (Object.keys(counts).length) large[family] = counts;
    }
  }
  const verbs = [...workerCostVerbs, ...workerCostVerbs.map((v) => "UID " + v), "OTHER"];
  return {
    ...numbers(fields, totals),
    reasons,
    would_skip_but_changed: numbers(fields.would_skip_but_changed, workerCostReasons),
    light_audit_changed: numbers(fields.light_audit_changed, workerCostReasons),
    tail_would_skip_but_worked: numbers(fields.tail_would_skip_but_worked, workerCostReasons),
    tail_audit_worked: numbers(fields.tail_audit_worked, workerCostReasons),
    tail_would_skip: numbers(fields.tail_would_skip, workerCostReasons),
    capabilities,
    ...(Object.keys(large).length ? { large_mailbox_folders: large } : {}),
    classes: numbers(fields.classes, classes),
    verbs: numbers(fields.verbs, verbs),
    wakes: numbers(fields.wakes, workerCostWakes),
    turns: numbers(fields.turns, ["inbox", "arrival", "full", "import"]),
  };
}
