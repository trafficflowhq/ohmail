import { describe, expect, it } from "vitest";

import { parseDuration } from "../src/ical/values.js";
import { addDuration } from "../src/time/duration.js";
import { instant } from "../src/time/types.js";

const zones = { offsetAt: () => null };
const low = Date.parse("0001-01-01T00:00:00Z");
const high = Date.parse("9999-12-31T23:59:59Z");

describe("addDuration on instants at the year edges", () => {
  it("refuses one second past the last writable second of year 9999", () => {
    expect(addDuration(instant(high), parseDuration("PT1S")!, zones)).toBeNull();
  });

  it("refuses one second before the first writable second of year 1", () => {
    expect(addDuration(instant(low), parseDuration("-PT1S")!, zones)).toBeNull();
  });

  it("keeps the last second of year 9999 when reached from below", () => {
    expect(addDuration(instant(high - 1000), parseDuration("PT1S")!, zones)).toEqual(instant(high));
  });

  it("keeps the first second of year 1 when reached from above", () => {
    expect(addDuration(instant(low + 1000), parseDuration("-PT1S")!, zones)).toEqual(instant(low));
  });

  it("leaves an instant inside the years untouched by a zero duration", () => {
    expect(addDuration(instant(high + 999), parseDuration("PT0S")!, zones)).toEqual(instant(high + 999));
  });
});
