/**
 * WHAT A LATER LETTER SAYS OF AN EVENT THE CALENDAR ALREADY HOLDS. An organizer changes or cancels a meeting by mail;
 * the copy on the calendar stays as it was until the letter is answered. The event itself says so meanwhile, and at
 * the letter's own time where that is another one. Nothing is changed here: the letter is still the person's to answer.
 */
import { namesOccurrence, type ZoneSource } from "@ohmail/cal-core";
import type { EntityReader } from "@ohmail/client-engine";
import type { CalendarEventRecord, CalendarTime, EngineMessage, MessageInvitationDTO } from "@ohmail/wire";
import { senderCheckFact } from "../../screener/sender-check.js";
import { placeOfFolder } from "../../reader/head-model.js";
import { ELSEWHERE, invitationStart, sameOccurrence } from "./letters.js";

type Letter = Pick<
  EngineMessage,
  "id" | "mailboxId" | "date" | "from" | "folder" | "invitation" | "senderCheck" | "authVerdict"
>;
type Said = {
  readonly letter: Letter;
  readonly invitation: MessageInvitationDTO;
  readonly organizerKey: string;
};

export interface LaterWord {
  readonly letter: string;
  readonly cancelled: boolean;
  /** The start the letter gives, for one day alone or the day of a series the letter names. */
  readonly start: CalendarTime | null;
}

const folded = (address: string | null | undefined): string => address?.trim().toLowerCase() ?? "";

/** A key of a single day: pure digits, the milliseconds of a moment or of a day's midnight. */
const DAY_KEY = /^-?\d+$/;

/** The organizer's own letters alone: a cancellation anybody could write would strike a meeting that stands. */
function trusted({ letter, invitation }: Pick<Said, "letter" | "invitation">): boolean {
  return (
    (invitation.method === "REQUEST" || invitation.method === "CANCEL") &&
    !!invitation.organizer &&
    !!invitation.invitedAddress &&
    folded(invitation.organizer) === folded(letter.from.address) &&
    !ELSEWHERE.has(placeOfFolder(letter.folder) ?? "") &&
    senderCheckFact(letter)?.reason !== "failed"
  );
}

/** The person's own invitee where the calendar knows it: a letter to another address says nothing of them. */
function addressedToMe(record: CalendarEventRecord, invited: string | null): boolean {
  const own = record.hideAttendee;
  if (typeof own === "string" && own !== "") return folded(own) === folded(invited);
  // Where the identity is not known, the event must name one invitee alone and the letter must
  // name it: with two addresses either could be the person's, and a letter to one is no word
  // on the other.
  return (
    record.invitees.length === 1 && record.invitees.some(({ address }) => folded(address) === folded(invited))
  );
}

/** A DTSTAMP more than this far past the letter's own date is a clock that lies, not an order. */
const STAMP_AHEAD_MS = 86_400_000;

/**
 * The letter's DTSTAMP as milliseconds, or null where it carries none that reads: one that does not
 * parse, or one more than a day past the letter's own date in the mirror, is no stamp.
 */
const stampMs = ({ letter, invitation }: Said): number | null => {
  if (typeof invitation.stampedAt !== "string") return null;
  const ms = Date.parse(invitation.stampedAt);
  if (!Number.isFinite(ms)) return null;
  const arrived = typeof letter.date === "string" ? Date.parse(letter.date) : Number.NaN;
  return Number.isFinite(arrived) && ms - arrived > STAMP_AHEAD_MS ? null : ms;
};

/**
 * The letter of the latest revision among all of them, answered ones too. Letters of one revision are ordered by
 * their stamp whatever they say; where a stamp is missing the letters must all cancel for one of them to stand,
 * and where the stamps are the same and not all cancelling nothing is told and the meeting stands.
 */
function latestOf(mine: readonly Said[]): Said | null {
  const top = Math.max(...mine.map(({ invitation }) => invitation.sequence));
  const atTop = mine.filter(({ invitation }) => invitation.sequence === top);
  const [first] = atTop;
  if (atTop.length === 1) return first ?? null;
  let best: { readonly said: Said; readonly ms: number } | null = null;
  let tied = false;
  for (const said of atTop) {
    const ms = stampMs(said);
    if (ms === null)
      // A missing stamp cannot order the letters: unanimous cancellation is still one decision,
      // a mix of methods says nothing.
      return atTop.every(({ invitation }) => invitation.method === "CANCEL") ? (first ?? null) : null;
    if (best === null || ms > best.ms) {
      best = { said, ms };
      tied = false;
    } else if (ms === best.ms) {
      tied = true;
    }
  }
  if (!tied) return best?.said ?? null;
  // Equal newest stamps that all cancel are one decision, not a tie: a letter held twice says
  // cancel once. Stamps that mix a cancellation with anything else still tell nothing.
  const equal = atTop.filter((said) => stampMs(said) === best?.ms);
  return equal.every(({ invitation }) => invitation.method === "CANCEL") ? (equal[0] ?? null) : null;
}

/** The organizer's letters about a meeting the person takes part in, those that are addressed to them. */
function ofThisPerson(
  record: CalendarEventRecord,
  mailboxId: string | null,
  candidates: readonly Said[],
): Said[] {
  if (record.myAnswer === null || record.myAnswer === "declined") return [];
  const organizerKey = folded(record.organizer?.address);
  return candidates.filter(
    ({ letter, invitation, organizerKey: said }) =>
      organizerKey === said &&
      // The server's own check: where the connection names a mailbox, its letters are the person's; where none is
      // named, the letter must be addressed to the person's own invitee.
      (mailboxId === null
        ? addressedToMe(record, invitation.invitedAddress)
        : mailboxId === letter.mailboxId),
  );
}

/** Those of them that speak of this day: the letters that name it, and the ones for the whole. */
function ofThisDay(
  record: CalendarEventRecord,
  key: string | null,
  zones: ZoneSource,
  letters: readonly Said[],
): Said[] {
  // The whole is called off for a day of its own only while no newer letter calls it back.
  const whole = letters.filter(({ invitation }) => invitation.recurrenceId === "");
  const calledOff = whole.length > 0 && latestOf(whole)?.invitation.method === "CANCEL";
  return letters.filter(({ invitation: { recurrenceId, method } }) => {
    if (recurrenceId === "") return sameOccurrence(record, "", zones) || (calledOff && method === "CANCEL");
    // With the day's key in hand a letter that names one day matches that key and no other, though the record's own
    // id names another day: a series changed "from here on" draws every later day from it.
    return key === null
      ? sameOccurrence(record, recurrenceId, zones)
      : namesOccurrence(recurrenceId, key, record.start.zone, zones);
  });
}

export type LaterWords = (
  record: CalendarEventRecord,
  /** The occurrence's key, for a day the series' rule makes. */
  key: string | null,
  mailboxId: string | null,
) => LaterWord | null;

export function laterWordsOf(letters: readonly Letter[], zones: ZoneSource): LaterWords {
  const byCopy = new Map<string, Said[]>();
  const byUid = new Map<string, Said[]>();
  const put = (into: Map<string, Said[]>, key: string, said: Said) => {
    const bucket = into.get(key);
    if (bucket) bucket.push(said);
    else into.set(key, [said]);
  };
  for (const letter of letters) {
    const { invitation } = letter;
    if (!invitation || !trusted({ letter, invitation })) continue;
    const said: Said = { letter, invitation, organizerKey: folded(invitation.organizer) };
    if (invitation.calendarEventId) put(byCopy, invitation.calendarEventId, said);
    put(byUid, invitation.uid, said);
  }
  if (byUid.size === 0) return () => null;

  // A year of shift letters under one meeting id: where every letter names a single day by digits,
  // each day gets its own bucket, so asking about one day reads no letter of another. One letter
  // for the whole series keeps its letters together; a wall key is not indexed either.
  const byDay = new Map<string, Map<string, Said[]>>();
  for (const [uid, all] of byUid) {
    if (all.length < 2) continue;
    if (!all.every(({ invitation }) => DAY_KEY.test(invitation.recurrenceId))) continue;
    const days = new Map<string, Said[]>();
    for (const said of all) put(days, said.invitation.recurrenceId, said);
    byDay.set(uid, days);
  }

  return (record, key, mailboxId) => {
    if (record.status === "cancelled") return null;
    const copy = byCopy.get(record.id);
    // A provider's copy is the invitation itself; a copy made from the letter has a name of its own.
    const days = copy ? undefined : byDay.get(record.uid);
    const lookup = key ?? record.recurrenceId;
    const candidates =
      days && DAY_KEY.test(lookup) ? (days.get(lookup) ?? []) : (byUid.get(record.uid) ?? []);
    const mine = copy ?? ofThisDay(record, key, zones, ofThisPerson(record, mailboxId, candidates));
    if (mine.length === 0) return null;
    // The newest revision among all the letters, answered ones too: only then is it asked whether it
    // still has to be said, so an older cancellation cannot win over a newer invitation.
    const last = latestOf(mine);
    if (last === null) return null;
    const { letter, invitation } = last;
    // The person answered the newest letter: the event is the one they answered, and nothing waits to be said.
    if (invitation.answer !== null) return null;
    const answered = mine.flatMap(({ invitation: i }) => (i.answer === null ? [] : [i.sequence]));
    const held = copy && answered.length > 0 ? Math.max(...answered) : record.sequence;
    if (invitation.sequence < held) return null;
    if (invitation.sequence === held) {
      // One revision the person answered: only stamps trusted on both letters say the newest
      // came after that answer. Without them the meeting rings.
      const at = stampMs(last);
      const answers = mine
        .filter(({ invitation: i }) => i.answer !== null && i.sequence === held)
        .map(stampMs);
      const stamped = answers.filter((ms): ms is number => ms !== null);
      if (at === null || answers.length === 0 || stamped.length !== answers.length) return null;
      if (at <= Math.max(...stamped)) return null;
    }
    const cancelled = invitation.method === "CANCEL";
    return {
      letter: letter.id,
      cancelled,
      // A letter naming one day of a series carries that day's own new time; one for the whole carries none.
      start:
        cancelled || (record.repeat !== null && invitation.recurrenceId === "")
          ? null
          : invitationStart(invitation),
    };
  };
}

const known = new WeakMap<EntityReader, { stamp: number; zones: ZoneSource; words: LaterWords }>();

/** What the letters a mirror holds say, worked out once for each state of the mail, however many ask. */
export function laterWordsIn(mirror: EntityReader, zones: ZoneSource): LaterWords {
  const stamp = mirror.stampOf("message");
  const held = known.get(mirror);
  // The words place a letter by these zone rules, so rules the device changed are new words even while the
  // mail itself stands still.
  if (held?.stamp === stamp && held.zones === zones) return held.words;
  const words = laterWordsOf(mirror.list<EngineMessage>("message"), zones);
  known.set(mirror, { stamp, zones, words });
  return words;
}
