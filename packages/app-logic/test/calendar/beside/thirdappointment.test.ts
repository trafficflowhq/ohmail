/**
 * THE SAME THIRD MEETING ON A CONTACT CARD WHEN EQUAL ENTRIES ARRIVE IN REVERSE ORDER: two events on the same minute
 * with the same title, so nothing but the record itself can say which of them the card's last link opens.
 */
import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import type { ShownOccurrence } from "../../../src/calendar/index.js";
import { comingUpOf, todayRowsOf } from "../../../src/calendar/beside/index.js";

const GUEST = "card.guest@beside.test";
const ZONES = intlZones();
const DAY = "2026-12-28";
const at08 = Date.parse("2026-12-28T08:00:00.000Z");

/** One shown occurrence of a single, confirmed event the guest is invited to. */
function meeting(id: string, title: string, from: string, to: string): ShownOccurrence {
  return {
    occurrence: {
      uid: `${id}@here.test`,
      key: DAY,
      start: { kind: "instant", epochMs: Date.parse(from) },
      end: { kind: "instant", epochMs: Date.parse(to) },
      source: "single",
      event: {},
    },
    key: null,
    day: DAY,
    record: {
      id,
      title,
      status: "confirmed",
      recurrenceId: "",
      thisAndFuture: false,
      organizer: null,
      myAnswer: null,
      invitees: [{ address: GUEST }],
    },
    series: null,
    writes: null,
    calendar: { id: "cal-1", access: "owner", color: null },
  } as unknown as ShownOccurrence;
}

const clock = { day: DAY, minute: 480, zone: "UTC", zones: ZONES, nowMs: at08 };

const at = (from: string, to: string, id: string, title: string) =>
  meeting(id, title, `2026-12-28T${from}:00.000Z`, `2026-12-28T${to}:00.000Z`);

const first = [
  at("09:00", "09:30", "early", "Review"),
  at("10:00", "10:30", "mid", "Review"),
  at("11:00", "11:30", "z", "Review"),
  at("11:00", "11:30", "a", "Review"),
];
const reversed = [...first].reverse();

const openedBy = (rows: readonly { ref: { event: string } }[]) => rows.map((r) => r.ref.event);

describe("the same third meeting on a card in either input order", () => {
  it("keeps the same three links when the equal pair arrives in either order", () => {
    for (const items of [first, reversed]) {
      expect(openedBy(comingUpOf(items, GUEST, 3, clock))).toEqual(["early", "mid", "a"]);
      expect(todayRowsOf(items, clock).map((r) => r.id)).toEqual(["early", "mid", "a", "z"]);
    }
  });

  it("still puts a different title first at the same minute", () => {
    const items = first.map((o) =>
      o.record.id === "z" ? { ...o, record: { ...o.record, title: "Agenda" } } : o,
    );
    expect(openedBy(comingUpOf(items, GUEST, 3, clock))).toEqual(["early", "mid", "z"]);
    expect(todayRowsOf(items, clock).map((r) => r.id)).toEqual(["early", "mid", "z", "a"]);
  });
});
