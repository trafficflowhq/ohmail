import type { RepoPort } from "../ports.js";
import { DEFAULT_OHBOX_POLICY, evaluateRules, personRulePlace, type OhboxPolicy } from "../rules.js";
import { identityOfRow } from "../sender-check.js";
import type { Destination, NormalizedMessage } from "../types.js";
import { nameRoleOf } from "./folder-roles.js";

/**
 * MAIL OF A SENDER THE PERSON LET IN, LYING IN THE PROVIDER'S JUNK. A new letter is answered as it is
 * stored (`pipeline.ts#planChange`); this is the same answer for the letters stored there before, and
 * the one bound both share. How the two never fight the person or the provider: only a letter ohmail
 * FIRST met in Junk is lifted, and only once. Every later move of it is on record (`change_log`), so a
 * letter the person puts into Junk with another mail program, or the provider puts back, stays.
 */

/** Nothing older leaves Junk by itself: years of old spam in a new mailbox stay where they are. */
export const JUNK_LIFT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * From when on a letter may leave this mailbox's Junk by a rule: the last days, and never before the
 * mailbox was connected. `undefined` where ohmail files nothing in it (gone, or folders switched off).
 */
export async function junkLiftSince(
  repo: { getMailbox(mailboxId: string): Promise<{ foldersOff: boolean; connectedAt?: Date } | null> },
  mailboxId: string, now: Date,
): Promise<Date | undefined> {
  const box = await repo.getMailbox(mailboxId);
  if (box == null || box.foldersOff || box.connectedAt === undefined) return undefined;
  return new Date(Math.max(box.connectedAt.getTime(), now.getTime() - JUNK_LIFT_WINDOW_MS));
}

/** A stored letter of the provider's Junk, as the router reads one. */
export interface JunkLetter {
  messageId: string;
  fromAddress: string;
  fromName: string | null;
  subject: string;
  senderCheck: string | null;
  senderCheckBrand: string | null;
  observedFolder: string;
  headers: unknown;
  bodyText: string | null;
}

/**
 * Which of these letters a rule of the person's files elsewhere, and where, each read as if its sender were
 * confirmed. The lift asks it of confirmed ones; "Not junk" of any, because there the person says so.
 */
export async function junkLifts<L extends JunkLetter>(
  letters: readonly L[], repo: Pick<RepoPort, "listRules" | "knownSenders" | "ownAddresses">, accountId: string,
  ohboxPolicy: OhboxPolicy = DEFAULT_OHBOX_POLICY,
): Promise<Array<{ letter: L; to: Destination }>> {
  if (letters.length === 0) return [];
  const rules = await repo.listRules(accountId);
  const knownSenders = await repo.knownSenders(accountId);
  const ownAddresses = await repo.ownAddresses(accountId);
  return letters.flatMap((letter) => {
    const msg: NormalizedMessage = {
      canonical: { messageIdHeader: null, bodyHash: "" }, subject: letter.subject,
      from: { name: letter.fromName, address: letter.fromAddress.toLowerCase() }, to: [], cc: [], date: null,
      headers: (letter.headers as Record<string, string[]> | null) ?? {}, textBody: letter.bodyText ?? "", htmlBody: null,
      hasAttachments: false, attachments: [],
    };
    const decision = evaluateRules({
      msg, rules, knownSenders, ownAddresses, auth: "pass", identity: identityOfRow(letter), ohboxPolicy,
    });
    const to = personRulePlace(decision, { msg, rules, auth: "pass" });
    // A rule may name any folder: into the spam folder itself is no way out of it.
    return to === null || to === letter.observedFolder || nameRoleOf(to) === "junk" ? [] : [{ letter, to }];
  });
}
