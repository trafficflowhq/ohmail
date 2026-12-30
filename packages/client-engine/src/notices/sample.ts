/**
 * WHAT THIS DEVICE'S COPY SAYS NOW, AS THE GATE COMPARES IT. Read from the letters and drafts the
 * copy holds, and nothing of them leaves here but how many and which ids: the counts are the rail's
 * own, so a notice and the number beside the Ohbox never disagree.
 */
import type { EngineDraft, EngineMessage } from "@ohmail/wire";
import { ohboxUnreadIds } from "../ohbox-rows.js";
import { ohboxView, resurfacedThreads, screenerSegments, type ScreenerSegments } from "../selectors.js";
import { senderKey } from "../own-address.js";
import type { EntityReader } from "../store.js";
import type { CalendarSample, NoticeDevices, NoticeSample, SendStanding } from "./gate.js";

/**
 * Where an unsent draft stands. Only a send with an appointment waits, and it keeps its time until it went; one handed
 * back with its failure went wrong.
 */
function standingOf(draft: Pick<EngineDraft, "status" | "sendAt" | "sendError">): SendStanding {
  if (draft.status === "scheduled" || (draft.sendAt && draft.status !== "unverified")) return "waiting";
  return typeof draft.sendError === "string" && draft.sendError !== "" ? "failed" : "draft";
}

/** How long a letter that poses as a company waits before a notice counts it: past the moment that may file it. */
const POSING_SETTLES_MS = 2 * 60_000;

/**
 * A waiting sender's key as a fingerprint: hex of FNV-1a over the folded key. The sample holds it
 * only to tell one settle's senders from the next's, and hex holds no letter's words, so no address
 * ever sits in the sample the census reads.
 */
function fingerprintOf(key: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16);
}

/**
 * The waiting senders a notice counts: not yet one whose letters pose as a company and all came just now,
 * which ohmail may file to Spam a moment later. One still waiting after that is a new sender like any
 * other: `nextAt` says when the next one counts. By when the mailbox recorded the letter, which nothing
 * changes later, so a sender counted once stays counted. `keys` names the senders counted, for a
 * settle that swaps one waiting sender for another to still see the new one; `null`: the queue is
 * only a page of the whole, so the names are no whole answer. Held here, never sent or stored.
 */
function announced(reader: EntityReader, nowMs: number): {
  waiting: number; nextAt: number | null; keys: ReadonlySet<string> | null; source: ScreenerSegments["source"];
} {
  const s = screenerSegments(reader);
  const keys = new Set<string>();
  let deferred = 0;
  let nextAt: number | null = null;
  for (const row of s.waiting) {
    if (row.checked?.reason === "impersonation") {
      const settlesAt = POSING_SETTLES_MS + Math.min(...row.held.map((held) => {
        const at = Date.parse(reader.get<EngineMessage>("message", held.id)?.arrivedAt ?? "");
        return Number.isNaN(at) ? 0 : at;
      }));
      if (settlesAt > nowMs) {
        deferred += 1;
        nextAt = nextAt === null ? settlesAt : Math.min(nextAt, settlesAt);
        continue;
      }
    }
    keys.add(fingerprintOf(senderKey(row.from.address)));
  }
  const waiting = s.waitingTotal - deferred;
  return {
    waiting,
    nextAt,
    keys: s.waitingCursor !== null || keys.size !== waiting ? null : keys,
    source: s.source,
  };
}

/** A whole number from nothing upwards, as a count is: no string, no fraction, nothing negative. */
const count = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;

/**
 * THE ACCOUNT'S NAMED DEVICES, READ CLOSED from the copy's one settings record: its own three
 * members `devicesMade`, `devicesRevoked` and `devices`, each a whole number, or `null`. Null for
 * anything else: no settings record yet or more than one, a record that is no object, a member
 * missing or only inherited, a string or a fraction where a number belongs (an older server sends
 * none of the three). All three or nothing, built new: no other member of the record is read, and
 * nothing of a device but these numbers can come out of here.
 */
export function devicesOf(reader: EntityReader): NoticeDevices | null {
  const records = reader.list<unknown>("settings");
  if (records.length !== 1) return null;
  const record = records[0];
  if (typeof record !== "object" || record === null) return null;
  const own = (name: string): unknown => (Object.hasOwn(record, name) ? (record as Record<string, unknown>)[name] : undefined);
  const made = own("devicesMade");
  const revoked = own("devicesRevoked");
  const live = own("devices");
  return count(made) && count(revoked) && count(live) ? { made, revoked, live } : null;
}

/**
 * The sample of `reader`. `devices` is handed in by the surface, from its engine's own copy
 * ({@link devicesOf}): the copy a surface presents is not always the one that holds the settings
 * record, and a surface that is not told hands `null`. So is `calendar`, the calendar's sample as
 * the page reads it on the reader's clock (`calendarSampleOf`); a surface with no calendar hands `null`.
 * `ohboxIds` is every letter of the Ohbox, read or not: only one that was not there before arrived, and
 * a letter marked unread again did not. `nextWaitingAtMs` is when the next waiting sender starts to count,
 * with nothing else moving; `null`: none is held back.
 */
export function noticeSampleOf(
  reader: EntityReader, devices: NoticeDevices | null = null, calendar: CalendarSample | null = null, nowMs: number = Date.now(),
): NoticeSample & {
  readonly unreadIds: ReadonlySet<string>; readonly ohboxIds: ReadonlySet<string>; readonly nextWaitingAtMs: number | null;
  /** The senders now counted as waiting, by key; `null` where the queue is only a page of it. */
  readonly waitingKeys: ReadonlySet<string> | null;
  readonly waitingSource: ScreenerSegments["source"];
} {
  const sends = new Map<string, SendStanding>();
  for (const draft of reader.list<EngineDraft>("draft")) {
    sends.set(draft.id, draft.status === "sent" ? "sent" : standingOf(draft));
  }
  const resurfaced = resurfacedThreads(reader);
  const view = ohboxView(reader);
  const unreadIds = new Set(ohboxUnreadIds(resurfaced, view));
  const ohboxIds = new Set<string>();
  for (const row of resurfaced) for (const m of row.members) ohboxIds.add(m.id);
  for (const m of view.newForYou) ohboxIds.add(m.id);
  for (const m of view.previouslySeen) ohboxIds.add(m.id);
  const screener = announced(reader, nowMs);
  return {
    ohboxUnread: unreadIds.size,
    unreadIds,
    ohboxIds,
    screenerWaiting: screener.waiting,
    nextWaitingAtMs: screener.nextAt,
    waitingKeys: screener.keys,
    waitingSource: screener.source,
    sends,
    devices,
    calendar,
  };
}

/**
 * THE NAME A DEVICE KEEPS THE NUMBERS IT HAS TOLD OF AN ACCOUNT'S DEVICES UNDER, the account's scope
 * after it (`app-logic/src/notices/told-devices.ts` reads and writes it). Here, beside the reader of
 * the numbers it is compared with, so every surface's sweep names it from the engine, as it names the
 * routing intents'.
 */
export const TOLD_DEVICES_PREFIX = "ohmail.notices.devices.told.";
