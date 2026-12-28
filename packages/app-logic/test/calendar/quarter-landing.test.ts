import { expect, it } from "vitest";
import { intlZones, instant } from "@ohmail/cal-core";
import type { GridItem } from "../../src/calendar/grid/index.js";
import { moveTime, reschedule } from "../../src/calendar/reschedule.js";

// Both start between quarter hours with half a minute left over, as a real drag reads them.
const morning: GridItem = {
  id: "morning",
  start: instant(Date.parse("2026-12-01T10:12:30Z")),
  end: instant(Date.parse("2026-12-01T10:35:30Z")),
};
const evening: GridItem = {
  id: "evening",
  start: instant(Date.parse("2026-12-01T23:00:30Z")),
  end: instant(Date.parse("2026-12-01T23:45:30Z")),
};

it("a drag lands the quarter hour and keeps the odd seconds in the move", () => {
  const zones = intlZones();
  const shift = moveTime(morning, 15, true, "UTC", zones);
  expect(shift).toEqual({ minute: 630, minutes: 17.5, length: 23 });
  const moved = reschedule(morning.start, morning.end, 0, shift?.minutes ?? 0, "UTC", zones);
  expect(moved).toEqual({
    start: { kind: "instant", value: "20261201T103000Z" },
    end: { kind: "instant", value: "20261201T105300Z" },
  });
});

it("a late drag ends the day at midnight instead of spilling seconds into the next", () => {
  const zones = intlZones();
  const shift = moveTime(evening, 15, true, "UTC", zones);
  expect(shift?.minutes).toBe(14.5);
  const moved = reschedule(evening.start, evening.end, 0, shift?.minutes ?? 0, "UTC", zones);
  expect(moved?.end).toEqual({ kind: "instant", value: "20261202T000000Z" });
});

it("without snapping, the keyboard step keeps every second", () => {
  const zones = intlZones();
  const shift = moveTime(morning, 15, false, "UTC", zones);
  expect(shift?.minutes).toBe(15);
  const moved = reschedule(morning.start, morning.end, 0, shift?.minutes ?? 0, "UTC", zones);
  expect(moved?.start).toEqual({ kind: "instant", value: "20261201T102730Z" });
});
