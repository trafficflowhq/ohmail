/**
 * THE NAME A MAILBOX'S LETTERS CARRY. Moved here as it stood from the phone's own form, which still names it by its
 * old path: the one connect form asks for the name where a phone organizes its own mailbox, and a rule has one home.
 */

import { ownNameSuits } from "@trafficflow/core/sender-name";
import type { Shown } from "./state.js";
import { NAME_REFUSED } from "./standalone-said.js";
import type { ConnectPurposeKind, ConnectTyped, SenderFacts } from "./types.js";

/** The longest sender name a letter carries — the server's own bound. */
export const SENDER_NAME_MAX = 100;

/**
 * A typed sender name as it is stored: whitespace collapsed and trimmed, or `null` when blank. A
 * control character or a name past {@link SENDER_NAME_MAX} is refused (`undefined`), never cut.
 */
export function senderNameOf(text: string): string | null | undefined {
  if (/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/.test(text)) return undefined;
  const name = text.replace(/\s+/g, " ").trim();
  if (name === "") return null;
  return Array.from(name).length > SENDER_NAME_MAX ? undefined : name;
}

/** When a mailbox's name was decided, then when the mailbox was made: a time a server did not say is the oldest. */
const byDecision = (a: SenderFacts["mailboxes"][number], b: SenderFacts["mailboxes"][number]): number => {
  const at = (stamp: string | undefined): number => Date.parse(stamp ?? "") || 0;
  return at(a.senderNameDecidedAt) - at(b.senderNameDecidedAt) || at(a.createdAt) - at(b.createdAt);
};

/**
 * THE NAME THE FIELD SHOWS FOR A NEW MAILBOX BEFORE ANYBODY TYPED IN IT, "" for none. An address connected before
 * shows what was decided for it last, by the time of the decision, none included. Otherwise the person's own name, and
 * only where the address speaks for that person (`ownNameSuits`).
 */
export function shownSenderName(address: string, sender: SenderFacts): string {
  const at = address.trim().toLowerCase();
  const before = sender.mailboxes
    .filter((mailbox) => mailbox.address.toLowerCase() === at)
    .sort(byDecision)
    .pop();
  if (before !== undefined) return before.displayName ?? "";
  const own = senderNameOf(sender.own ?? "");
  if (!own || own.includes("@")) return "";
  const suits = ownNameSuits(at, own);
  const first = sender.mailboxes.every((mailbox) => mailbox.status === "disabled");
  return suits === "always" || (suits === "first" && first) ? own : "";
}

/** The name in its field: what was typed, or the one a new mailbox would send under; undefined where nobody can say. */
export function senderNameShown(typed: ConnectTyped, sender: SenderFacts | undefined): string | undefined {
  return typed.displayName ?? (sender === undefined ? undefined : shownSenderName(typed.address, sender));
}

/** A name that cannot be stored: said at the press, and its field takes the keys. */
export const nameRefused = (purpose: ConnectPurposeKind): Shown => ({
  said: purpose === "standalone" ? NAME_REFUSED : { ns: "mailboxes", key: "senderNameInvalid" },
  calm: false,
  wants: "displayName",
});
