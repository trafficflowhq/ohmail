/**
 * AN OCCURRENCE'S FACE: what a view draws of it, made from its record, its calendar, its connection and what waits
 * for it. Pure; the words come in from the `event` namespace, so the face says them in the reader's language.
 */
import {
  invitedByOthers,
  shownAnswerOf,
  viewOnlyOf,
  type CalendarConnectionRecord,
  type CalendarRecord,
  type ShownOccurrence,
} from "@ohmail/app-logic/calendar";
import { contactAddressKey } from "@ohmail/app-logic/calendar/beside";
import { repliesUnsupported } from "@ohmail/app-logic/calendar/invitations";
import { displayAddressee } from "@ohmail/app-logic/text/idn";
import type { Status } from "./save-status.js";
import { canEditRecord, canProposeRecord, sharedCalDav } from "./editable-event.js";
import type { CalendarEventView } from "./view.js";

/** An event as every view takes it: the time grid's face, and the words Search finds it by. */
export interface CalendarEventFace extends CalendarEventView {
  readonly recordId: string;
  readonly busy?: boolean;
  readonly updatedAt?: string;
  readonly seriesUpdatedAt?: string;
  readonly people: readonly string[];
  /**
   * Extra search words a person may go by: the address of every named participant, plus the distinct
   * display token of an attendee entry that sits in the organizer's own place (a second spelling of it),
   * so search still finds that seat even though the face shows it once.
   */
  readonly searchAddresses?: readonly string[];
  /** The place kept for search, where a later letter's word stands on the shown second line. */
  readonly searchPlace?: string | null;
  readonly notes: string | null;
  readonly viewOnlyReason?: "busy" | "subscription" | "permission";
  /** View-only because the account's sign-in waits to be renewed, not for another of the reasons above. */
  readonly signInNeeded?: true;
  readonly localRefusal?: string;
  readonly review?: boolean;
  readonly conflict?: boolean;
  readonly replyUnconfirmed?: boolean;
  readonly repliesUnsupported?: true;
  readonly answerRefusal?: NonNullable<ShownOccurrence["writes"]["refusal"]>;
  readonly editRefusal?: NonNullable<ShownOccurrence["writes"]["refusal"]>;
  readonly retryWriteId?: string;
  /** A refused update whose guests the calendar can never hear: retrying cannot change that, letting go can. */
  readonly guestRefused?: true;
  readonly failedCreate?: NonNullable<ShownOccurrence["writes"]["refusal"]>;
  /** A local CalDAV create is still settling and may receive an immediate move. */
  readonly pendingCreate?: true;
  readonly invitation?: import("../reader/InvitationLetterCard.js").InvitationLetterProps;
  /** The account's own answer to this day, where it gave one; `apart`: a day of a series answered otherwise than the series. */
  readonly said?: { readonly answer: "accepted" | "tentative" | "declined"; readonly apart: boolean };
}

export interface FaceWords {
  /** What a later letter of the organizer says of the event, in the reader's words. */
  readonly later?: (item: ShownOccurrence) => CalendarEventFace["letter"] | undefined;
  readonly statusOf?: (item: ShownOccurrence, id: string) => Status | null;
  readonly selected?: string;

  readonly busy: () => string;
  readonly waitingDevice: string;
  readonly waitingProvider: string;
  readonly notSaved: string;
  readonly replyUnconfirmed: string;
}

/** Transfers cannot be replayed. Native moves keep the ordinary recovery actions. */
export function needsWriteReview(
  act: ShownOccurrence["record"]["writes"][number]["act"] | undefined,
  word: ShownOccurrence["writes"]["refusal"],
) {
  return (
    word !== null &&
    ((act?.kind === "calendar_event_move" && act.copyThenRemove === true) ||
      (act?.kind === "calendar_event_update" && (word === "version_stale" || word === "answer_changed")))
  );
}

function stateOf(
  o: ShownOccurrence,
  answer: ShownOccurrence["record"]["myAnswer"],
  waits: boolean,
): CalendarEventView["state"] {
  if (o.record.status === "cancelled") return "off";
  if (waits) return "to-answer";
  if (o.record.status === "tentative" || answer === "tentative") return "maybe";
  return "plain";
}

function saidOf(
  o: ShownOccurrence,
  answer: ShownOccurrence["record"]["myAnswer"],
): Pick<CalendarEventFace, "said"> {
  if (answer !== "accepted" && answer !== "tentative" && answer !== "declined") return {};
  return {
    said: {
      answer,
      apart: o.series !== null && o.key !== null && shownAnswerOf(o.series) !== answer,
    },
  };
}

/** Its time can be moved in a view: it stands at a time of its own, and the account may change or propose one. */
function timeEditableOf(
  o: ShownOccurrence,
  connection: CalendarConnectionRecord | undefined,
  own: readonly string[] | null,
  proposals: boolean,
): boolean {
  return (
    !o.zoneUnknown &&
    o.record.end !== null &&
    (canEditRecord(o.record, connection, own, o.calendar.access, o.series) ||
      (proposals && canProposeRecord(o.record, own, sharedCalDav(o.calendar.access, connection))))
  );
}

// Each name is read once. A name of only spaces leaves the person unfindable, so the address stands in its
// place; a named participant stays findable by address too: the name displaces it in people, not in search.
// An attendee with the organizer's own address key is that seat a second time, not a second guest: the face
// shows it once, but a name written differently there stays a search word.
function guestPeople(o: ShownOccurrence) {
  const people: string[] = [];
  const searchAddresses: string[] = [];
  const add = ({ name, address }: { name?: string | null; address: string }, repeatOfHost?: boolean) => {
    const token = displayAddressee(name, address);
    if (!repeatOfHost) {
      people.push(token);
    } else if (token !== people[0]) {
      searchAddresses.push(token);
    }
    if (token !== address) searchAddresses.push(address);
  };
  const hostKey = o.record.organizer ? contactAddressKey(o.record.organizer.address) : null;
  if (o.record.organizer) add(o.record.organizer);
  for (const invitee of o.record.invitees)
    add(invitee, hostKey !== null && hostKey !== "" && contactAddressKey(invitee.address) === hostKey);
  return { people, searchAddresses };
}

/** Faces built together share guest names by record: one lookup per recurring meeting. */
export type GuestMap = Map<ShownOccurrence["record"], ReturnType<typeof guestPeople>>;

/** A refusal for the guests of a write on a calendar that still cannot send them invitations: retrying is useless. */
function guestRefusedOf(
  refusal: ShownOccurrence["writes"]["refusal"],
  o: ShownOccurrence,
  connection: CalendarConnectionRecord | undefined,
) {
  return refusal === "invitees_unsupported" && repliesUnsupported(o.calendar, connection);
}

function guestsOf(o: ShownOccurrence, guests?: GuestMap) {
  let found = guests?.get(o.record);
  if (found === undefined && guests !== undefined) {
    found = guestPeople(o);
    guests.set(o.record, found);
  }
  return found ?? guestPeople(o);
}

/** The reason a calendar is read-only that the card names, when the reason is not a waiting sign-in. */
function reasonOf(
  calendar: CalendarRecord,
  connection: CalendarConnectionRecord | undefined,
): CalendarEventFace["viewOnlyReason"] {
  return connection?.provider === "ics" || calendar.subscribed
    ? "subscription"
    : calendar.access === "reader"
      ? "permission"
      : undefined;
}

export function faceOf(
  o: ShownOccurrence,
  connections: ReadonlyMap<string, CalendarConnectionRecord>,
  words: FaceWords,
  tone: CalendarEventView["tone"],
  own: readonly string[] | null,
  proposals: boolean,
  guests?: GuestMap,
): CalendarEventFace {
  const event = (o.series ?? o.record).id;
  // A single override keeps its stored key even when this device reads its zone differently.
  const key = o.occurrence.source === "override" && !o.record.thisAndFuture ? o.record.recurrenceId : o.key;
  const id = key === null ? o.record.id : `${event}@${key}`;
  const time = {
    id,
    recordId: o.record.id,
    updatedAt: o.record.updatedAt,
    ...(o.series && { seriesUpdatedAt: o.series.updatedAt }),
    start: o.occurrence.start,
    end: o.occurrence.end,
    tone,
    ref: { event, occurrence: key, day: o.day },
    ...(o.zoneUnknown && { zoneUnknown: true as const }),
    ...(o.zonePending && { zonePending: true as const }),
  };
  if (o.calendar.access === "busy") {
    return {
      ...time,
      title: words.busy(),
      state: "plain",
      repeats: null,
      viewOnly: true,
      viewOnlyReason: "busy",
      waits: false,
      status: null,
      second: null,
      people: [],
      notes: null,
    };
  }
  const rejected = words.statusOf && o.writes.refusals?.find((r) => r.key === words.selected);
  const local = words.statusOf && (rejected ?? o.writes.refusals?.at(-1));
  const refusal = rejected?.word ?? o.writes.refusal;
  const connection = connections.get(o.calendar.connectionId);
  // A new event our server refused is on this device alone: the calendar's access says nothing of it.
  const keptAlone = o.writes.neverSent === true && refusal !== null;
  const viewOnly = keptAlone ? false : viewOnlyOf(o.calendar, connection);
  const viewOnlyReason = keptAlone ? undefined : reasonOf(o.calendar, connection);
  // A view-only face with no other reason and a connection whose sign-in waits to be renewed: the card says so.
  const signInNeeded = viewOnly && viewOnlyReason === undefined && connection?.status === "reconnect";
  const refusedWriteId = rejected ? rejected.writeId : o.writes.refusedWriteId;
  const conflict = refusal === "version_stale" || refusal === "answer_changed";
  const review =
    !!words.statusOf &&
    !!refusedWriteId &&
    needsWriteReview(o.record.writes.find((mark) => mark.id === refusedWriteId)?.act, refusal);
  const replyUnconfirmed = refusal === "answer_unconfirmed";
  const replyUnverified = refusal === "answer_unverified";
  const checkingReply = o.writes.replyUnconfirmed === true;
  const invited = invitedByOthers(
    o.record,
    new Set((own ?? []).map((address) => address.trim().toLowerCase())),
    o.calendar,
  );
  // A personal copy filed from a mailed answer has no organizer and no provider answer, so it is no invitation;
  // the answer mailed for it is still the account's own, and its card says it.
  const mailed = invited ? undefined : o.record.mailAnswer;
  const answer = invited
    ? checkingReply || replyUnconfirmed
      ? o.record.myAnswer
      : shownAnswerOf(o.record)
    : (mailed ?? null);
  const answered = invited || mailed !== undefined;
  const activeInvitation = invited && o.record.status !== "cancelled";
  const unsupported = activeInvitation && !viewOnly && repliesUnsupported(o.calendar, connection);
  const waits = activeInvitation && !unsupported && answer === "none";
  // A local or provider-pending create has no refusal yet. Keep it movable while the
  // provider settles, and reserve the recovery card for an actual create refusal.
  const pendingShape =
    connection?.provider === "caldav" && (!o.record.uid || o.record.uid.startsWith("pending:"));
  const pendingCreate = pendingShape && refusal === null;
  const failedCreate = keptAlone || (pendingShape && refusal !== null) ? refusal : null;
  const letter = words.later?.(o);
  const status = statusOf(o, words, id, !!refusal, replyUnconfirmed || checkingReply || replyUnverified);
  const { people, searchAddresses } = guestsOf(o, guests);
  return {
    ...time,
    ...(o.record.busy === false && { busy: false }),
    title: o.record.title,
    state: stateOf(o, answer, waits),
    repeats: o.occurrence.source === "override" ? "apart" : o.occurrence.source === "rule" ? "series" : null,
    viewOnly,
    viewOnlyReason,
    ...(signInNeeded && { signInNeeded: true as const }),
    timeEditable: !viewOnly && !failedCreate && timeEditableOf(o, connection, own, proposals),
    waits,
    ...(answered ? saidOf(o, answer) : {}),
    ...(letter && { letter, searchPlace: o.record.place }),
    status,
    ...(unsupported && { repliesUnsupported: true }),
    ...(invited && refusal !== null && { answerRefusal: refusal }),
    ...(!invited && !conflict && !failedCreate && refusal !== null && { editRefusal: refusal }),
    ...(guestRefusedOf(refusal, o, connection) && { guestRefused: true }),
    ...(replyUnconfirmed && { replyUnconfirmed }),
    ...(failedCreate && { failedCreate }),
    ...(pendingCreate && { pendingCreate: true as const }),
    ...(local && !local.writeId && local.key && { localRefusal: local.key }),
    ...(review && { review }),
    ...(!failedCreate &&
      (conflict
        ? { conflict }
        : !viewOnly && refusedWriteId && refusal !== "earlier_refused" && !replyUnverified
          ? { retryWriteId: refusedWriteId }
          : {})),
    second: o.record.place,
    people,
    ...(searchAddresses.length && { searchAddresses }),
    notes: o.record.notes,
  };
}

function statusOf(o: ShownOccurrence, words: FaceWords, id: string, refusal: boolean, checking: boolean) {
  const { waiting } = o.writes;
  return words.statusOf && (refusal || o.writes.refusals?.length)
    ? { text: words.notSaved, failed: true, mark: "warn" as const }
    : words.statusOf && o.writes.stage
      ? words.statusOf(o, id)
      : checking
        ? { text: words.replyUnconfirmed, failed: false }
        : refusal
          ? { text: words.notSaved, failed: true }
          : waiting === "device"
            ? { text: words.waitingDevice, failed: false }
            : waiting === "provider"
              ? { text: words.waitingProvider, failed: false }
              : null;
}
