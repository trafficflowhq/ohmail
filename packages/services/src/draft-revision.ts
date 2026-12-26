import { draftRevisionInput } from "@trafficflow/core/outbound-text";
import { createHash } from "node:crypto";
import { ServiceError } from "./errors.js";

type DraftContent = Parameters<typeof draftRevisionInput>[0];

/**
 * WHICH VERSION OF A DRAFT A CLIENT IS LOOKING AT — the token a send names to say which row it was
 * composed against (`SendInput.ifContentRevision`).
 *
 * Derived, not stored: `updated_at` moves when an identical buffer is written back, which is what
 * two windows autosaving one draft do all day, and refusing there is a false alarm about a message
 * nobody changed. A client carries back what the DTO gave it as a write precondition. Recovery
 * can also match that same revision to a saved copy. `threadId` is out (a merge repoints
 * the row under the author); `rationale` and the schedule are out, being undelivered.
 */
export function draftContentRevision(row: DraftContent): string {
  return createHash("sha256").update(draftRevisionInput(row), "utf8").digest("hex");
}

export function requireDraftContentRevision(row: DraftContent, ifContentRevision: string | undefined): void {
  if (ifContentRevision && ifContentRevision !== draftContentRevision(row)) {
    throw new ServiceError("draft_changed", 409, "This draft changed in another window. Review it before sending.");
  }
}

/**
 * NO LETTER GOES OUT UNDER A NAME OTHER THAN THE ONE ON SCREEN: `seen` is the sender name the press was made under, null
 * for none, against the one the mailbox has as the send reads it. Undefined: a client that does not say.
 */
export function requireSenderName(displayName: string | null | undefined, seen: string | null | undefined): void {
  if (seen !== undefined && (seen?.trim() || null) !== (displayName?.trim() || null)) {
    throw new ServiceError("sender_name_changed", 409, "This mailbox sends under another name now. Check the sender before sending.");
  }
}

/**
 * THE NAME AN APPOINTMENT WAS MADE UNDER (`drafts.send_name`), written with the appointment's own key and mailbox, a line
 * each: it speaks for that appointment alone. One made by an API that does not know the column has another key, so
 * whatever an earlier one left there says nothing about it. Null: the press stated no name.
 */
const appointmentOf = (sendKey: string, mailboxId: string): string => `${sendKey}\n${mailboxId}\n`;
export const sendNameFor = (sendKey: string, mailboxId: string, seen: string | null | undefined): string | null =>
  seen === undefined ? null : `${appointmentOf(sendKey, mailboxId)}${seen?.trim() ?? ""}`;
/** What this send goes out under as its own appointment, null for no name; undefined where nothing speaks for it. */
export function appointedName(row: { sendName: string | null; mailboxId: string }, key: string): string | null | undefined {
  const own = appointmentOf(key, row.mailboxId);
  return row.sendName?.startsWith(own) ? row.sendName.slice(own.length) || null : undefined;
}

/**
 * WHOSE SAVE THE CONTENT IS (`drafts.saved_by`): the version it left and the digest of its key. A writer that knows
 * nothing of the name (an older server, an erasure, an appointment's files) moves the version, and the name ends.
 */
export const draftSavedAs = (row: DraftContent, savedBy: string): string => `${draftContentRevision(row)}.${savedBy}`;
export function draftSavedByOf(row: DraftContent & { savedBy: string | null }): string | undefined {
  const at = row.savedBy?.lastIndexOf(".") ?? -1;
  return at > 0 && row.savedBy!.slice(0, at) === draftContentRevision(row) ? row.savedBy!.slice(at + 1) : undefined;
}
