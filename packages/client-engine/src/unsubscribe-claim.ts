/**
 * WHAT A SCREEN-OUT PRESS SAYS ABOUT THE ONE-CLICK UNSUBSCRIBE, BEFORE THE PRESS — one decider for
 * every surface (web card, row, bulk and sheet; the desktop; the phone's sheet and toasts).
 *
 * A confirmed press can send for the waiting letters it files. A held letter with a one-click
 * route and a confirmed sender makes the warning definite (`sends`). A letter whose route or sender is
 * not known yet makes it a condition (`may_send`). Where no letter can be asked for, nothing is sent
 * and nothing is said (`none`). The account's switch, its mailboxes' confirmation support and the
 * press's filing path decide whether it is armed.
 */
import type { EngineMessage, MessageBodyRecord, UnsubscribeHeaderState } from "@ohmail/wire";
import type { EntityReader } from "./store.js";

export type UnsubscribeClaim = "sends" | "may_send" | "none";

/** One held letter as the claim reads it: its one-click posture and what its provider said of its author. */
export interface UnsubscribeLetter {
  /** `null` while its body is unread. */
  posture: UnsubscribeHeaderState | null;
  authVerdict: EngineMessage["authVerdict"];
}

/** The letters a press may grant a request for: a known "no" to either question is a no. */
export function unsubscribeMayAsk({ posture, authVerdict }: UnsubscribeLetter): boolean {
  return (posture === null || posture === "one_click") && (authVerdict == null || authVerdict === "pass");
}

export function unsubscribeClaim(o: {
  armed: boolean;
  /** The held letters the client can read. */
  letters: readonly UnsubscribeLetter[];
}): UnsubscribeClaim {
  if (!o.armed) return "none";
  const asked = o.letters.filter(unsubscribeMayAsk);
  if (asked.length === 0) return "none";
  return asked.some((l) => l.posture === "one_click" && l.authVerdict === "pass") ? "sends" : "may_send";
}

/**
 * One letter's posture as the server stated it, or `null` when no answer carrying it is held: a body
 * not yet read, still loading, failed, or written by a build that predates the field. `bodyOf`'s
 * `"no_header"` default is right for an action and wrong here, where it would silence a claim.
 */
export function unsubscribePostureOf(reader: EntityReader, messageId: string): UnsubscribeHeaderState | null {
  const rec = reader.get<MessageBodyRecord>("message_body", messageId);
  if (!rec || rec.state !== "ready" || typeof rec.unsubscribe !== "string") return null;
  return rec.unsubscribe;
}

/**
 * Can a screen-out on this account unsubscribe by itself at all: some mailbox not disconnected is one
 * where a sender can be confirmed (`MailboxDTO.providerConfirms`: its provider's word is read, or the
 * organizer checks the sender's own signature). Where none is, every verdict is `unavailable` and the
 * server makes no automatic request, so the caller's press is not armed. `null` (not read yet) and a
 * row that cannot say answer yes: the failure to avoid is an unsubscribe nobody was told about.
 */
export function autoUnsubscribeConfirms(
  mailboxes: readonly { status?: string | null; providerConfirms?: boolean }[] | null,
): boolean {
  if (mailboxes === null) return true;
  return mailboxes.some((m) => m.status !== "disabled" && m.providerConfirms !== false);
}

/** One held letter off the mirror, as {@link unsubscribeClaim} reads it. */
export function unsubscribeLetterOf(reader: EntityReader, messageId: string): UnsubscribeLetter {
  return {
    posture: unsubscribePostureOf(reader, messageId),
    authVerdict: reader.get<EngineMessage>("message", messageId)?.authVerdict ?? null,
  };
}
