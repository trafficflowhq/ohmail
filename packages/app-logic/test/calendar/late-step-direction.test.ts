import { expect, it } from "vitest";
import { floating, intlZones, wall } from "@ohmail/cal-core";
import type { GridItem } from "../../src/calendar/grid/index.js";
import { moveTime } from "../../src/calendar/reschedule.js";

// A late meeting crosses midnight: 23:55 to 00:20, a quarter-of-an-hour trip.
const late: GridItem = {
  id: "x",
  start: floating(wall(2026, 12, 1, 23, 55)),
  end: floating(wall(2026, 12, 2, 0, 20)),
};

it("a keyboard step later leaves a late meeting where it stands, not ten minutes back", () => {
  expect(moveTime(late, 15, false, "UTC", intlZones())).toEqual({
    minute: 1435,
    minutes: 0,
    length: 25,
  });
});

it("the same late meeting still steps earlier by a full step", () => {
  expect(moveTime(late, -15, false, "UTC", intlZones())).toEqual({
    minute: 1420,
    minutes: -15,
    length: 25,
  });
});
