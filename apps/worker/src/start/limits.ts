/**
 * How many Quarantine members one cycle's sweep slice may move — the filing budget's argument
 * (`RECONCILE_MOVES_PER_CYCLE`) applied to the one-time sweep: a large pile rotates through the
 * serial queue rather than holding it, and the command stands until the pile is drained.
 */
export const JUNK_SWEEP_PER_CYCLE = 200;

/**
 * How often the leader runs the BUBBLE-UP RESURFACING pass, and NOT CONFIGURABLE. There is no
 * `TF_BUBBLE_UP_EVERY_MS` deliberately: an env var is the "absent config selects the dangerous
 * branch" trap — an unset `?? SOMETHING` picks a period nobody chose, and the failure is silent (a
 * snoozed message resurfaces late, or a deployment meaning 60 s runs the pass hourly). 60 s because
 * that is the granularity the promise is made at — `AppShell`'s resurface names a wall-clock minute
 * and `pollIntervalMs` is 60 s anyway, so a shorter period buys nothing but extra queries.
 */
export const BUBBLE_UP_EVERY_MS = 60_000;

/**
 * How often the leader runs the INBOUND-QUIET pass (the forwarding-detection heuristic,
 * mail 0078), and NOT CONFIGURABLE — a `const` for the reason {@link BUBBLE_UP_EVERY_MS} is:
 * an unset `?? something` would silently pick a period nobody chose.
 *
 * Six hours, `THREAD_JOIN_HEAL_EVERY_MS`'s cadence and for the same shape of reason: the
 * pass judges windows measured in WEEKS (`INBOUND_QUIET_WINDOW_MS` is fourteen days), so the
 * verdict cannot change between two cycles in any way a user could perceive, and every cycle
 * would be a fleet-wide grouped aggregate bought against no user-visible latency.
 */
export const INBOUND_QUIET_EVERY_MS = 6 * 60 * 60 * 1000;

/**
 * How soon the away-reply sweep retries while it is still owed — fifteen minutes. The sweep runs
 * ONCE PER WORKER PROCESS and its gate closes only on an attempt in which every account walked to
 * exhaustion; this interval governs the case where it did NOT (an account that threw, or hit the
 * safety bound), which would otherwise repeat on every cycle — a hot loop for a persistently failing
 * account. It starts DUE, so the first attempt is the first cycle after start. The pass is a REPAIR:
 * once a release carrying `autoReplyByUs` reaches every client, this and the pass it calls can be
 * deleted outright, which is why there is no daily belt.
 */
export const AWAY_REPLY_REDELIVER_RETRY_MS = 15 * 60 * 1000;
