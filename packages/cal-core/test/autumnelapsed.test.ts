import { describe, expect, it } from "vitest";
import { intlZones, parseDuration, wall, zoned } from "../src/index.js";
import { endOf, momentOf } from "../src/recur/span.js";

const zones = intlZones();
const oneHour = parseDuration(`PT${1}H`)!;
const zurich = "Europe/Zurich";

describe("an occurrence ending across the autumn clock change", () => {
  it("keeps the full hour of a meeting ending at the second 02:30", () => {
    const start = zoned(wall(2026, 10, 25, 2, 30), zurich);
    const end = endOf(start, { kind: "nominal", duration: oneHour }, null, zones);
    expect(momentOf(end, zones)).toBe(Date.UTC(2026, 9, 25, 1, 30));
    expect(end).toEqual(endOf(start, { kind: "exact", ms: 3_600_000 }, null, zones));
  });

  it("the day after still ends on the wall clock reading", () => {
    const start = zoned(wall(2026, 10, 26, 2, 30), zurich);
    const end = endOf(start, { kind: "nominal", duration: oneHour }, null, zones);
    expect(end).toEqual({ kind: "zoned", wall: wall(2026, 10, 26, 3, 30), tzid: zurich });
  });
});
