/**
 * THE SETTLED SHELF: a selector call where no record holds a write, no last applied proof stands,
 * the device holds nothing and nothing was refused returns the records as they are, without laying
 * an empty write queue over them. Where a write, a proof or a device act does exist, the general
 * path still runs and keeps its stage or refusal.
 */
import { describe, expect, it } from "vitest";
import type { CalendarEventAct, CalendarEventRecord, CalendarWriteMark } from "@ohmail/wire";
import { eventsWithWrites, type CalendarDeviceRefusal } from "../src/calendar-acts.js";

const BASE = "2026-11-15T09:00:00.000Z";

function row(id: string, over: Partial<CalendarEventRecord> = {}): CalendarEventRecord {
  return {
    id, calendarId: "cal-1", uid: `${id}@example.test`, recurrenceId: "", thisAndFuture: false, sequence: 0, status: "confirmed",
    title: "Studio review", notes: null, place: null, callLink: null,
    start: { kind: "instant", value: "20261118T090000Z" }, end: { kind: "instant", value: "20261118T100000Z" }, duration: null,
    startsAt: "2026-11-18T09:00:00.000Z", endsAt: "2026-11-18T10:00:00.000Z", occurrenceAt: null, repeat: null, busy: true, private: false,
    organizer: null, myAnswer: null, heldBack: false, invitees: [], alarms: [], cut: false, writes: [], updatedAt: BASE, ...over,
  };
}

const rename = (eventId: string, title: string): CalendarEventAct =>
  ({ kind: "calendar_event_update", eventId, base: BASE, scope: { kind: "record" }, change: { title } });

const mark = (over: Partial<CalendarWriteMark>): CalendarWriteMark =>
  ({ id: "w-1", key: "k-1", state: "pending", reason: null, act: null, part: null, at: BASE, ...over });

/** Counts the reads of a record's `writes`, without changing the record itself. */
function countWrites(r: CalendarEventRecord): { reads: number } {
  const box = { reads: 0 };
  const held = r.writes;
  Object.defineProperty(r, "writes", {
    get: () => {
      box.reads += 1;
      return held;
    },
    enumerable: true,
    configurable: true,
  });
  return box;
}

describe("the settled shelf", () => {
  it("hands a shelf with nothing waiting back with at most one read per record", () => {
    const rows = Array.from({ length: 10_000 }, (_, n) => row(`plain-${n}`));
    const boxes = rows.map((r) => countWrites(r));
    const shown = eventsWithWrites(rows, []);
    const reads = boxes.reduce((total, box) => total + box.reads, 0);
    expect(reads).toBeLessThanOrEqual(rows.length);
    expect(shown).toEqual(rows.map((record) => ({ record, waiting: null, refusal: null, refusedWriteId: null })));
    rows.forEach((record, n) => expect(shown[n]?.record).toBe(record));
  });

  it("answers seeded shelves exactly as the general path does", () => {
    let seed = 177;
    const draw = (n: number): number => {
      seed = (seed * 16807) % 2147483647;
      return seed % n;
    };
    // A refusal for an id no shelf holds: the general path still runs and changes nothing.
    const forced = new Map<string, CalendarDeviceRefusal>([["not-on-any-shelf", { word: "validation_failed" }]]);
    let seriesUid = "";
    for (let shelf = 0; shelf < 24; shelf++) {
      const rows: CalendarEventRecord[] = [];
      const size = draw(41);
      for (let n = 0; n < size; n++) {
        const kind = draw(4);
        if (kind === 3 && rows.length > 0) {
          rows.push(rows[draw(rows.length)]!); // A repeated id: the last value for the id wins.
          continue;
        }
        const id = `row-${shelf}-${n}`;
        if (kind === 1) {
          seriesUid = `${id}@example.test`;
          rows.push(row(id, { repeat: { rules: ["FREQ=WEEKLY"], excluded: [], added: [] } }));
        } else if (kind === 2) {
          rows.push(row(id, {
            uid: seriesUid || `${id}@example.test`,
            recurrenceId: "1763456400000",
            occurrenceAt: "2026-11-19T09:00:00.000Z",
            myAnswer: draw(2) === 0 ? null : "accepted",
          }));
        } else {
          rows.push(row(id));
        }
      }
      expect(eventsWithWrites(rows, []), `shelf ${shelf}`).toEqual(eventsWithWrites(rows, [], forced));
    }
  });

  it("keeps a device act's stage over its record", () => {
    const [shown] = eventsWithWrites([row("plain")], [{ key: "press-1", act: rename("plain", "Moved to the studio") }]);
    expect(shown?.record.title).toBe("Moved to the studio");
    expect(shown?.stage).toEqual({ at: "device", saved: true, wait: "sending" });
  });

  it("keeps a pending provider write waiting and staged", () => {
    const [shown] = eventsWithWrites([row("plain", { writes: [mark({ act: rename("plain", "Later title") })] })], []);
    expect(shown?.waiting).toBe("provider");
    expect(shown?.stage).toEqual({ at: "server", key: "k-1", writeId: "w-1", wait: "provider" });
  });

  it("keeps a refused write's refusal and its id", () => {
    const [shown] = eventsWithWrites(
      [row("plain", { writes: [mark({ id: "w-held", key: "k-held", state: "refused", reason: "version_stale" })] })], [],
    );
    expect(shown?.waiting).toBeNull();
    expect(shown?.refusal).toBe("version_stale");
    expect(shown?.refusedWriteId).toBe("w-held");
  });

  it("keeps a matching last applied proof as the stage", () => {
    const [shown] = eventsWithWrites([row("plain", { lastApplied: { key: "k-done", at: BASE } })], []);
    expect(shown?.waiting).toBeNull();
    expect(shown?.stage).toEqual({ at: "provider", key: "k-done", confirmedAt: BASE });
  });
});