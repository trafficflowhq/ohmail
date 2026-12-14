import type { Tx } from "@trafficflow/db";
import type { NormalizedMessage } from "@trafficflow/core/mail";

/**
 * WHAT THE RULE PASSES SHARE — the two writes every backwards-looking pass makes, in one place.
 *
 * `ohbox-tidy.ts`, `rule-retro.ts` and `screener-auto.ts` each decide something different and then
 * do the same two things: put a stored row into the shape the rules layer reads, and write the new
 * placement as an INTENT. Both stood as three copies whose own comments said they were identical;
 * A shared test reads the write through two of the passes and
 * each pass's own suite covers the third.
 */

/** The columns the rules layer reads off a stored row. Every pass's row shape satisfies it. */
export interface RuleInputRow {
  fromAddress: string;
  subject: string;
  headers: Record<string, string[]>;
  /**
   * `message_bodies.text` read back, or `""` — the haystack for a rule's `body_contains` term
   * (mail 0052), so a pass and ingest match against the same string. `""` satisfies no term: a
   * body rule declines to fire, fail-closed for a narrowing conjunct. A pass that evaluates no
   * rules passes `""` because that is the truth there, not a shortcut.
   */
  bodyText: string;
  /**
   * The identity fact's inputs and its column (mail 0148): `messages.from_name`, `sender_check`
   * and `sender_check_brand`. A pass reads the identity fact through `identityOfRow`. The gate
   * uses the display name to check advisory billing claims.
   */
  fromName: string | null;
  senderCheck: string | null;
  senderCheckBrand: string | null;
}

/**
 * The persisted row in the shape `evaluateRules` reads — sender, subject, headers and the stored
 * plain text, all on disk. No IMAP, no MIME re-parse. `htmlBody` stays empty because no rule reads
 * it; if one ever does, this is where that becomes a visible lie.
 */
export function ruleInputOf(
  row: RuleInputRow,
  envelope?: Pick<NormalizedMessage, "to" | "cc"> & {
    canonical: { messageIdHeader: null; bodyHash: "" };
  },
): NormalizedMessage {
  return {
    canonical: envelope?.canonical ?? { messageIdHeader: null, bodyHash: "" },
    subject: row.subject,
    from: { name: row.fromName, address: row.fromAddress.toLowerCase() },
    to: envelope?.to ?? [],
    cc: envelope?.cc ?? [],
    date: null,
    headers: row.headers,
    textBody: row.bodyText,
    htmlBody: null,
    hasAttachments: false,
    attachments: [],
  };
}

export {
  writePlacementIntent as upsertDesired,
  type PlacementRow,
} from "@trafficflow/core/adapters/drizzle-repo";

/**
 * Per-mailbox authserv trust, resolved at most once per mailbox per run. The value is
 * CONFIGURATION (which provider serves the mailbox), so it is cached across pages. A caller already
 * in a transaction can read on that connection without borrowing a second slot from the pool.
 */
export function perMailboxAuthservTrust(
  db: Tx,
  read: (db: Tx, mailboxId: string) => Promise<ReadonlySet<string>>,
): (mailboxId: string, connection?: Tx) => Promise<ReadonlySet<string>> {
  const cache = new Map<string, ReadonlySet<string>>();
  return async (mailboxId: string, connection = db): Promise<ReadonlySet<string>> => {
    const hit = cache.get(mailboxId);
    if (hit) return hit;
    const ids = await read(connection, mailboxId);
    cache.set(mailboxId, ids);
    return ids;
  };
}
