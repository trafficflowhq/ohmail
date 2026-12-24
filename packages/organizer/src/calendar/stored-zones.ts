/**
 * STORED EVENTS OF A CALENDAR FILE, WORKED OUT AGAIN. A row stored before the readers took a file's own zones keeps a
 * zone's bare name, which no device can place. The file's text stands beside it, so its times are read from there once
 * more, through the one planner and apply of a reading. Nobody is asked, and nothing of the file is written.
 */
import { and, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import { DEFAULT_LIMITS, inKnownZones, readCalendar } from "@ohmail/cal-core";
import { calCalendars, calEvents } from "@trafficflow/db";
import { FILE_ZONES_REVISION, zonesRead } from "@trafficflow/db/calendar";
import { applyChunk, applyChunks, chunksOf, planItems, type ApplyContext } from "./apply.js";
import type { StoredCalendar } from "./calendars.js";
import { inConnection, type ConnectionDb, type ConnectionKey, type HeldConnection } from "./connection.js";
import type { MapContext, Upsert } from "./map.js";
import { remember } from "./memory.js";
import type { CalendarSyncDeps, CalendarSyncMemory } from "./types.js";
import { TURN_MS } from "./words.js";

/** Files read from the store in one go, at most so many and so much text: one larger than that is read alone. */
const FILES_AT_ONCE = 50;
const BYTES_AT_ONCE = 4_000_000;

interface StoredFile {
  readonly id: string;
  readonly bytes: number;
}

/** What ends the step for this turn; its rest is done in the next ones. */
interface StepBounds {
  readonly signal: AbortSignal;
  readonly yieldAsked?: () => boolean;
}

interface Step {
  readonly changed: number;
  readonly more: boolean;
}

interface PassStart {
  readonly held: HeldConnection;
  readonly calendars: readonly StoredCalendar[];
  readonly own: ReadonlySet<string>;
}

/** The files of this calendar with a time in a zone the platform does not know, in the order of their names. */
async function unplacedFiles(apply: ApplyContext): Promise<StoredFile[] | "gone"> {
  return inConnection(apply.db, apply.key, async ({ tx }) => {
    const mine = and(
      eq(calEvents.accountId, apply.key.accountId),
      eq(calEvents.calendarId, apply.calendar.id),
    );
    const named = await tx
      .selectDistinct({ start: calEvents.startZone, end: calEvents.endZone })
      .from(calEvents)
      .where(and(mine, or(isNotNull(calEvents.startZone), isNotNull(calEvents.endZone))));
    const unknown = [...new Set(named.flatMap(({ start, end }) => [start, end]))].filter(
      (zone): zone is string => zone !== null && apply.zones.offsetAt(zone, 0) === null,
    );
    if (unknown.length === 0) return [];
    const those = tx
      .select({ id: calEvents.providerId })
      .from(calEvents)
      .where(and(mine, or(inArray(calEvents.startZone, unknown), inArray(calEvents.endZone, unknown))));
    const files = await tx
      .select({ id: calEvents.providerId, bytes: sql<number>`octet_length(${calEvents.original})` })
      .from(calEvents)
      .where(and(mine, isNotNull(calEvents.original), inArray(calEvents.providerId, those)));
    return files
      .map(({ id, bytes }) => ({ id, bytes: Number(bytes) }))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  });
}

/** How many files from `at` on are read together. */
function together(files: readonly StoredFile[], at: number): number {
  let bytes = 0;
  let n = 0;
  while (n < FILES_AT_ONCE && at + n < files.length) {
    bytes += files[at + n]!.bytes;
    if (n > 0 && bytes > BYTES_AT_ONCE) break;
    n += 1;
  }
  return n;
}

async function storedFiles(
  apply: ApplyContext,
  ids: readonly string[],
  dav: boolean,
): Promise<Upsert[] | "gone"> {
  const rows = await inConnection(apply.db, apply.key, ({ tx }) =>
    tx
      .select({ id: calEvents.providerId, version: calEvents.versionTag, text: calEvents.original })
      .from(calEvents)
      .where(
        and(
          eq(calEvents.accountId, apply.key.accountId),
          eq(calEvents.calendarId, apply.calendar.id),
          inArray(calEvents.providerId, [...ids]),
          isNotNull(calEvents.original),
        ),
      ),
  );
  if (rows === "gone") return rows;
  return rows.flatMap(({ id, version, text }) => {
    const read = readCalendar(text!, DEFAULT_LIMITS);
    if (!read.ok) return [];
    return inKnownZones(read.calendar.events, read.calendar.timezones, apply.zones).map((event): Upsert => ({
      kind: "upsert",
      id,
      version: version ?? "",
      event,
      text,
      ...(dav && read.dropped.length > 0 && { resourceIncomplete: true as const }),
    }));
  });
}

async function readCalendarZones(
  apply: ApplyContext,
  map: MapContext,
  dav: boolean,
  standing: { readonly marked: boolean; readonly everRead: boolean },
  memory: CalendarSyncMemory,
  full: () => boolean,
): Promise<Step | "gone" | "halted"> {
  const all = await unplacedFiles(apply);
  if (all === "gone") return all;
  // Its first reading ends with the mark by itself.
  if (all.length === 0 && (standing.marked || !standing.everRead)) return { changed: 0, more: false };
  // A file that says nothing of its zone stays among them: an earlier turn came as far as this name.
  const done = memory.zonesAt.get(apply.calendar.id);
  const files = done === undefined ? all : all.filter(({ id }) => id > done);
  if (files.length > 0) {
    // An open reading that already passed one of these objects would take its new rows for rows nobody named.
    memory.readings.delete(apply.calendar.id);
    const begun = await applyChunk(apply, [], async (tx) => {
      await tx.update(calCalendars).set({ readCheckpoint: null, readOwner: null }).where(rowOf(apply));
    });
    if (!begun.ok) return begun.why;
  }
  let changed = 0;
  for (let at = 0; at < files.length;) {
    if (apply.halted()) return "halted";
    const batch = files.slice(at, at + together(files, at));
    const items = await storedFiles(
      apply,
      batch.map(({ id }) => id),
      dav,
    );
    const plan = items === "gone" ? items : await planItems(apply, items, map);
    if (plan === "gone") return plan;
    const written = await applyChunks(apply, chunksOf(plan.works));
    if (!written.ok) return written.why;
    changed += written.changed;
    at += batch.length;
    remember(memory.zonesAt, apply.calendar.id, batch.at(-1)!.id);
    if (at < files.length && full()) return { changed, more: true };
  }
  if (standing.marked) {
    memory.zonesAt.delete(apply.calendar.id);
    return { changed, more: false };
  }
  const said = await applyChunk(apply, [], async (tx, changes) => {
    await tx
      .update(calCalendars)
      .set({ readerRevision: FILE_ZONES_REVISION, updatedAt: sql`now()` })
      .where(rowOf(apply));
    changes.push({ kind: "calendar", id: apply.calendar.id, op: "update" });
  });
  if (!said.ok) return said.why;
  memory.zonesAt.delete(apply.calendar.id);
  return { changed: changed + said.changed, more: false };
}

const rowOf = (apply: ApplyContext) =>
  and(eq(calCalendars.accountId, apply.key.accountId), eq(calCalendars.id, apply.calendar.id));

/**
 * The calendars of a connection whose stored rows still lack their files' zones, each once. A large one is no reason to
 * hold up the others: after a turn's time, or when a save waits, the step ends behind the files it just read, and `more`
 * asks for the next turn.
 */
export async function readStoredZones(
  deps: CalendarSyncDeps,
  db: ConnectionDb,
  key: ConnectionKey,
  word: string,
  { held, calendars, own }: PassStart,
  { signal, yieldAsked }: StepBounds,
): Promise<Step | "gone" | "halted"> {
  // Whose answer a row holds is told by the server's own addresses: until they are known, the rows wait.
  if (word === "caldav" && (held.principal === null || held.organizerAddresses === null))
    return { changed: 0, more: false };
  const until = deps.clock.now() + TURN_MS;
  const full = () => signal.aborted || yieldAsked?.() === true || deps.clock.now() >= until;
  let changed = 0;
  for (const cal of calendars) {
    // The mark says what this program wrote. Another version may have written beside it (a move back, two at once), so
    // a marked calendar is looked at once by every worker that starts.
    if (word !== "caldav" && word !== "ics") continue;
    if (deps.memory.zonesSeen.has(cal.id)) continue;
    const apply: ApplyContext = {
      db,
      key,
      calendar: { id: cal.id, providerId: cal.providerId },
      zones: deps.zones,
      unite: false,
      shown: null,
      halted: deps.halted,
    };
    const map: MapContext = {
      zones: deps.zones,
      ownAddresses: own,
      principal: held.principal,
      schedulingAddresses: held.organizerAddresses ?? [],
      ownCalendar: cal.access === "owner",
      sharedWritableCalendar: cal.access === "writer",
    };
    const dav = word === "caldav";
    const marked = zonesRead(word, cal.readerRevision);
    const step = await readCalendarZones(
      apply,
      map,
      dav,
      { marked, everRead: cal.lastSyncedAt !== null },
      deps.memory,
      full,
    );
    if (typeof step === "string") return step;
    changed += step.changed;
    if (step.more) return { changed, more: true };
    if (marked || step.changed > 0) remember(deps.memory.zonesSeen, cal.id, true);
  }
  return { changed, more: false };
}
