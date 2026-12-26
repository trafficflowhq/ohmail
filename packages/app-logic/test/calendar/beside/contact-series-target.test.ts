/**
 * THE CONTACT CARD'S LIST: what comes up with one person names a changed day by the key the views name it with —
 * the stored key only for a single changed day, otherwise the key the expansion made for that day.
 */
import { describe, expect, it } from "vitest";
import { intlZones, plainDate } from "@ohmail/cal-core";
import { calendarOf, invitation, ZURICH } from "../invitations/fixtures.js";
import { occurrencesIn } from "../../../src/calendar/window.js";
import { comingUpOf } from "../../../src/calendar/beside/today.js";

const zones = intlZones();
const wrap = (record: ReturnType<typeof invitation>) => ({
  record,
  waiting: null,
  refusal: null,
  refusedWriteId: null,
});

const dayKey = (day: number) => String(Date.UTC(2026, 10, day, 8));

function comingUp(thisAndFuture: boolean) {
  const master = invitation("oak", "20261116", {
    endsAt: null,
    repeat: { rules: ["FREQ=DAILY;COUNT=4"], added: [], excluded: [] },
  });
  const branch = invitation("oak-later", "20261117", {
    uid: master.uid,
    recurrenceId: dayKey(17),
    thisAndFuture,
    start: { kind: "zoned", value: "20261117T100000", zone: ZURICH },
    end: { kind: "zoned", value: "20261117T103000", zone: ZURICH },
  });
  const shown = occurrencesIn({
    events: [wrap(master), wrap(branch)],
    calendars: [calendarOf()],
    query: { from: plainDate(2026, 11, 16), to: plainDate(2026, 11, 19) },
    zone: ZURICH,
    zones,
  }).shown;
  return comingUpOf(shown, master.organizer!.address, 3, {
    day: "2026-11-17",
    minute: 480,
    zone: ZURICH,
    zones,
  });
}

describe("what comes up with one person", () => {
  it("names each day of a series changed from one day on by its own key", () => {
    const rows = comingUp(true);
    expect(rows.map((r) => r.day)).toEqual(["2026-11-17", "2026-11-18", "2026-11-19"]);
    for (const day of [17, 18, 19]) {
      const row = rows.find((r) => r.day === `2026-11-${day}`)!;
      expect(row.id).toBe(`oak@${dayKey(day)}`);
      expect(row.ref).toEqual({ event: "oak", occurrence: dayKey(day), day: `2026-11-${day}` });
    }
  });

  it("names a single changed day by the key it stored", () => {
    const rows = comingUp(false);
    expect(rows.map((r) => r.day)).toEqual(["2026-11-17", "2026-11-18", "2026-11-19"]);
    expect(rows[0]!.id).toBe(`oak@${dayKey(17)}`);
    expect(rows.map((r) => r.ref)).toEqual([
      { event: "oak", occurrence: dayKey(17), day: "2026-11-17" },
      { event: "oak", occurrence: dayKey(18), day: "2026-11-18" },
      { event: "oak", occurrence: dayKey(19), day: "2026-11-19" },
    ]);
  });
});
