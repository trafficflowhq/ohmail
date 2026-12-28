/**
 * INVITATIONS AS LETTERS CARRY THEM: which of them still stand, and those the calendar does not hold itself. An
 * invitation that came by mail to an account whose calendar takes none of its own is on no calendar until it is
 * answered, so a list read from the calendars alone would say that nothing waits.
 */
import { eventTimeOf, namesOccurrence, storedTimeOf, type ZoneSource } from "@ohmail/cal-core";
import type { CalendarEventRecord, CalendarTime, EngineMessage, MessageInvitationDTO } from "@ohmail/wire";
import { placeOfFolder } from "../../reader/head-model.js";
import { displayAddressee } from "../../text/idn.js";
import { keyOf as addressKey } from "../beside/today.js";
import { daySpanOf } from "../spans/days.js";
import { compareInvitations, invitationMoment, type TimedRow } from "./model.js";

type Letter = Pick<EngineMessage, "id" | "mailboxId" | "subject" | "from" | "folder" | "invitation">;

const folded = (address: string | null | undefined): string => address?.trim().toLowerCase() ?? "";

/** What became of an invitation in later letters of its organizer, as the server reads them before an answer leaves. */
export interface InvitationStanding {
  readonly cancelled: boolean;
  /** The letter that cancelled this very event or day, where it lies here: the copy is taken off the calendar by it. */
  readonly cancelledBy: string | null;
  /** The letter with the newest later revision. */
  readonly replacedBy: string | null;
}

/** The letters a standing check may read: the whole list, or letters already bucketed by uid. */
type InvitationPeers = readonly Letter[] | ReadonlyMap<string, readonly Letter[]>;

export function invitationStandingOf(letter: Letter, letters: InvitationPeers): InvitationStanding {
  const asked = letter.invitation;
  let cancelled = false;
  let cancelledBy: { id: string; sequence: number } | null = null;
  let newest: { id: string; sequence: number } | null = null;
  if (!asked?.organizer || asked.method !== "REQUEST")
    return { cancelled: false, cancelledBy: null, replacedBy: null };
  const peers: readonly Letter[] = "get" in letters ? (letters.get(asked.uid) ?? []) : letters;
  for (const { id, mailboxId, invitation: other } of peers) {
    if (!other || other.uid !== asked.uid || id === letter.id || mailboxId !== letter.mailboxId) continue;
    if (folded(other.organizer) !== folded(asked.organizer)) continue;
    const sameDay = other.recurrenceId === asked.recurrenceId;
    if (other.method === "CANCEL" && (sameDay || other.recurrenceId === "")) {
      // The same revision may have been sent again after its cancellation: only the server can order those two.
      if (other.sequence <= asked.sequence) continue;
      cancelled = true;
      if (sameDay && other.sequence > (cancelledBy?.sequence ?? -1))
        cancelledBy = { id, sequence: other.sequence };
    } else if (other.method === "REQUEST" && sameDay && other.sequence > asked.sequence) {
      if (newest === null || other.sequence > newest.sequence) newest = { id, sequence: other.sequence };
    }
  }
  return {
    cancelled,
    cancelledBy: cancelledBy?.id ?? null,
    replacedBy: newest?.id ?? null,
  };
}

/** An invitation's start as its row keeps it, where the letter's own file is not read. */
export function invitationStart(
  invitation: Pick<MessageInvitationDTO, "start" | "startsAt">,
): CalendarTime | null {
  const { start, startsAt } = invitation;
  if (start && /^\d{8}$/.test(start)) return { kind: "date", value: start };
  if (startsAt) return storedTimeOf({ kind: "instant", epochMs: Date.parse(startsAt) });
  return start && /^\d{8}T\d{6}$/.test(start) ? { kind: "floating", value: start } : null;
}

/** Is this record the occurrence a letter names? */
export const sameOccurrence = (
  record: Pick<CalendarEventRecord, "recurrenceId" | "start">,
  key: string,
  zones: ZoneSource,
): boolean => namesOccurrence(key, record.recurrenceId, record.start.zone, zones);

/** Letters nobody is asked to answer yet: junk, screened out, or still at the door. */
export const ELSEWHERE: ReadonlySet<string> = new Set(["spam", "screened", "screener"]);

export interface LetterInvitationsInput {
  readonly letters: readonly Letter[];
  readonly events: readonly { readonly record: CalendarEventRecord }[];
  readonly ownAddresses: readonly string[];
  readonly todayKey: string;
  readonly zone: string;
  readonly zones: ZoneSource;
}

/** The mailed invitations from today on that no calendar holds as an invitation, the earliest day first. */
export function letterInvitations(input: LetterInvitationsInput): TimedRow[] {
  const invited = input.letters.filter((letter) => letter.invitation);
  const peers = new Map<string, Letter[]>();
  for (const letter of invited) {
    const uid = letter.invitation?.uid;
    if (!uid) continue;
    const bucket = peers.get(uid);
    if (bucket) bucket.push(letter);
    else peers.set(uid, [letter]);
  }
  const own = new Set(input.ownAddresses.map(folded));
  // The key index lets an exact hit skip the scan; records stay for the custom-zone fallback. The organizer
  // belongs in the key: a held copy says nothing of another organizer's request under the same meeting id.
  // Meetings no letter names are left out: their records are never read.
  const heldKey = (uid: string, organizer: string | null | undefined) =>
    JSON.stringify([uid, folded(organizer)]);
  const held = new Map<string, { keys: Set<string>; records: CalendarEventRecord[] }>();
  for (const { record } of input.events) {
    if (record.myAnswer === null) continue;
    if (record.uid !== "" && !peers.has(record.uid)) continue;
    const key = heldKey(record.uid, record.organizer?.address);
    const group = held.get(key);
    if (group) {
      group.keys.add(record.recurrenceId);
      group.records.push(record);
    } else held.set(key, { keys: new Set([record.recurrenceId]), records: [record] });
  }
  // A request meets its own organizer's held copies, and copies that name no organizer (the old way).
  const groupOf = (uid: string, organizer: string | null | undefined) => held.get(heldKey(uid, organizer));
  const holdsDay = (
    group: { keys: Set<string>; records: CalendarEventRecord[] } | undefined,
    recurrenceId: string,
  ) => {
    if (!group) return false;
    if (group.keys.has(recurrenceId)) return true;
    return (
      recurrenceId.includes("|") && group.records.some((r) => sameOccurrence(r, recurrenceId, input.zones))
    );
  };
  const rows = new Map<string, TimedRow>();
  for (const letter of invited) {
    const { invitation, mailboxId } = letter;
    if (!invitation || invitation.method !== "REQUEST" || !invitation.invitedAddress || !invitation.organizer)
      continue;
    if (own.has(folded(invitation.organizer)) || ELSEWHERE.has(placeOfFolder(letter.folder) ?? "")) continue;
    if (holdsDay(groupOf(invitation.uid, invitation.organizer), invitation.recurrenceId)) continue;
    if (holdsDay(groupOf(invitation.uid, null), invitation.recurrenceId)) continue;
    const key = JSON.stringify([
      mailboxId,
      folded(invitation.organizer),
      invitation.uid,
      invitation.recurrenceId,
    ]);
    const start = invitationStart(invitation);
    const at = start && eventTimeOf(start);
    const when = at && daySpanOf({ start: at, end: at }, input.zone, input.zones);
    if (rows.has(key) || !at || !when || when.first < input.todayKey) continue;
    const { cancelled, replacedBy } = invitationStandingOf(letter, peers);
    if (cancelled || replacedBy) continue;
    rows.set(key, {
      orderMs: invitationMoment(at, input.zone, input.zones),
      ref: { event: `letter-${letter.id}`, occurrence: null, day: when.first },
      letter: letter.id,
      recordId: `letter-${letter.id}`,
      updatedAt: "",
      title: letter.subject,
      day: when.first,
      organizer: displayAddressee(
        addressKey(letter.from.address) === addressKey(invitation.organizer) ? letter.from.name : null,
        invitation.organizer,
      ),
      calendarId: "",
      answer: invitation.answer ?? "none",
      cancelled: false,
      waiting: null,
      refusal: null,
      refusedWriteId: null,
      viewOnly: false,
      connectionStopped: false,
      when,
      place: null,
    });
  }
  return [...rows.values()].sort(compareInvitations);
}
