import { expect, it } from "vitest";
import { floating, intlZones, wall } from "@ohmail/cal-core";
import type { GridItem } from "../../src/calendar/grid/index.js";
import { moveTime } from "../../src/calendar/reschedule.js";

// Both start between quarter hours, so a drag lands between snaps.
const evening: GridItem = {
  id: "evening",
  start: floating(wall(2026, 12, 1, 23, 35)),
  end: floating(wall(2026, 12, 1, 23, 58)),
};
const morning: GridItem = {
  id: "morning",
  start: floating(wall(2026, 12, 1, 10, 12)),
  end: floating(wall(2026, 12, 1, 10, 35)),
};

it("a downward drag near the day end does not move an evening meeting earlier", () => {
  expect(moveTime(evening, 15, true, "UTC", intlZones())).toEqual({
    minute: 1415,
    minutes: 0,
    length: 23,
  });
});

it("a small upward drag keeps a between-quarters morning meeting where it stands", () => {
  expect(moveTime(morning, -2, true, "UTC", intlZones())).toEqual({
    minute: 612,
    minutes: 0,
    length: 23,
  });
});

it("a clear downward drag on the morning meeting still snaps as before", () => {
  expect(moveTime(morning, 15, true, "UTC", intlZones())).toEqual({
    minute: 630,
    minutes: 18,
    length: 23,
  });
});
