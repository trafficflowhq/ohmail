/**
 * THE SENT-MAIL REVIEW'S FILTERS, where both of its readers reach them: the review itself
 * (`services/consent-seed.ts`, which re-exports them unchanged) and the ingest's silent acceptance of
 * older sent history (`pipeline.ts`, `RepoPort.learnHistoricCorrespondents`), which must never accept
 * anybody the review would not have offered. Moved here whole from the review, unchanged.
 */

/**
 * How many of the user's own messages the seed reads.
 *
 * A bound rather than a promise: the review list says how many were scanned, and a mailbox
 * with more than this many sent messages gets its most recent ones. Recency is the right end
 * to keep — the people someone wrote to this year matter more than the ones they wrote to
 * once, a decade ago, and those old correspondents are exactly who the dormancy cutline is
 * designed to leave alone.
 */
export const SEED_SCAN_LIMIT = 5000;

/**
 * A Sent copy naming more people than this is a bulk send: the ingest's silent acceptance of older
 * sent history learns nobody from it, and the review does not offer its people again as new.
 */
export const HISTORIC_LETTER_MAX_RECIPIENTS = 50;

/* ── the robot filter ─────────────────────────────────────────────────────────────────── */

/**
 * Local parts that are a machine talking, not a person.
 *
 * Matched after stripping punctuation, so one entry covers `no-reply`, `no_reply` and
 * `noreply` — the same normalisation the routing engine uses for the same family.
 */
const ROBOT_LOCAL_PREFIXES = [
  "noreply", "donotreply", "nreply", "mailerdaemon", "postmaster", "bounce",
  "unsubscribe", "notification", "notifications", "automailer", "autoreply",
  "calendarserver", "nopreply",
];

/** Domains whose entire purpose is automated delivery. */
const ROBOT_DOMAIN_HINTS = ["bounce", "bounces", "mailer", "sendgrid.net", "amazonses.com"];

/** `no-reply@`, `bounces+tag@`, `calendar-server@` — punctuation-insensitive, like the router. */
export function isRobotAddress(address: string): boolean {
  const addr = address.trim().toLowerCase();
  const at = addr.lastIndexOf("@");
  if (at < 0) return true;
  const local = addr.slice(0, at).replace(/[^a-z0-9]/g, "");
  const domain = addr.slice(at + 1);
  if (ROBOT_LOCAL_PREFIXES.some((p) => local.startsWith(p))) return true;
  // VERP: `bounces+user=example.com@…` and the `+bounce`/`+unsub` tag family.
  if (/\+(bounce|unsub|remove|reject)/.test(addr.slice(0, at))) return true;
  return ROBOT_DOMAIN_HINTS.some((d) => domain === d || domain.endsWith(`.${d}`) || domain.startsWith(`${d}.`));
}

/** Subject shapes an auto-responder writes. Deliberately conservative — a false positive drops a real person. */
export const OUT_OF_OFFICE = /^\s*(re:\s*)?(out of (the )?office|automatic(al)? reply|auto(matic)?[- ]?reply|abwesenheit|absence du bureau|autoreply|ferienabwesenheit)/i;

/**
 * Did a machine write this — the three HEADER arms, the half two subsystems share. Harvesting
 * recipients out of the user's own out-of-office replies would read a machine's address book as
 * the user's; `Auto-Submitted: no` is RFC 3834's way of saying a human wrote it, so presence
 * alone is the wrong test. The Ohbox rule shares these headers. The Sent review and backfill
 * also check the subject. `packages/db/src/auto-reply-by-us.ts#machineSentHeadersWhere`
 * is these same three arms in SQL, and `auto-reply-by-us-parity.test.ts` asserts the two agree
 * row by row: neither is the definition, the pair is.
 */
export function hasMachineSentHeaders(headers: Readonly<Record<string, unknown>>): boolean {
  const values = (name: string): string[] => {
    if (!Object.prototype.hasOwnProperty.call(headers, name)) return [];
    const v = headers[name];
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  };
  if (values("auto-submitted").some((v) => !/^no$/i.test(v.trim()))) return true;
  if (values("precedence").some((v) => /bulk|auto[-_]?reply|junk|list/i.test(v))) return true;
  return values("x-auto-response-suppress").length > 0;
}
