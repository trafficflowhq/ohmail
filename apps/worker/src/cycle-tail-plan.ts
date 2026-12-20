/**
 * THE CYCLE TAIL'S SECTIONS, in the order the tail walks them, and the registry passes each runs.
 * `index.ts` builds its table from this list (a missing or extra implementation does not compile),
 * and `test/cycle-tail-census.test.ts` holds it equal to the registry's `cycle-tail` rows. The walk
 * is section-major, so the per-account suggest → act order holds within one tail.
 */
export const TAIL_SECTION_PLAN = [
  { name: "mailbox_erasure", need: "clock", passes: ["account_erasure", "mailbox_erasure"] },
  { name: "screener_suggest_owed", need: "clock", passes: ["screener_auto_suggest", "screener_auto_act"] },
  { name: "bubble_up", need: "clock", passes: ["bubble_up"] },
  { name: "workflow", need: "clock", passes: ["workflow_time_scan", "workflow_drain"] },
  { name: "routing_approval_expiry", need: "clock", passes: ["routing_approval_expiry"] },
  { name: "gate_release", need: "change", passes: ["gate_release"] },
  { name: "sender_check_backfill", need: "clock", passes: ["sender_check_backfill"] },
  // Before the correspondent retro, which asks these rows before it releases a claim (mail 0150).
  { name: "list_address_backfill", need: "change", passes: ["list_address_backfill"] },
  // After the list addresses are read: a list's address is a tie that keeps its claims held.
  { name: "screener_impersonation", need: "change", passes: ["screener_impersonation"] },
  // After the act's legacy contacts are marked (sender_check_backfill): it reads their source.
  { name: "act_admission_retire", need: "change", passes: ["act_admission_retire"] },
  { name: "rule_retro", need: "clock", passes: ["rule_retro"] },
  { name: "gap_catchup", need: "change", passes: ["gap_catchup"] },
  { name: "ohbox_tidy", need: "change", passes: ["ohbox_tidy"] },
  { name: "thread_join_heal", need: "clock", passes: ["thread_join_heal"] },
  { name: "inbound_quiet", need: "clock", passes: ["inbound_quiet"] },
  { name: "away_reply_flag_redeliver", need: "clock", passes: ["away_reply_flag_redeliver"] },
  { name: "storage_evict", need: "clock", passes: ["storage_evict"] },
  // After the trim: a snapshot taken then counts what the trim left.
  { name: "storage_stats", need: "clock", passes: ["storage_stats"] },
  { name: "screener_correspondent_retro", need: "clock", passes: ["screener_correspondent_retro"] },
  { name: "screener_auto_suggest", need: "clock", passes: ["screener_auto_suggest"] },
  { name: "screener_auto_act", need: "change", passes: ["screener_auto_act"] },
  // After the act: a letter it files this cycle is read where it now lies.
  { name: "needs_action", need: "clock", passes: ["needs_action"] },
  // Before the search backfill: a letter it fills gets its document in the same transaction.
  { name: "html_words_backfill", need: "clock", passes: ["html_words_backfill"] },
  { name: "search_index_backfill", need: "clock", passes: ["search_index_backfill"] },
  { name: "gone_letter_tidy", need: "clock", passes: ["gone_letter_tidy"] },
  { name: "global_maintenance", need: "clock", passes: ["global_maintenance"] },
] as const;

export type TailSectionName = (typeof TAIL_SECTION_PLAN)[number]["name"];
