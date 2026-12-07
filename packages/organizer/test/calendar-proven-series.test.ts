/**
 * A whole reading's silence about a series' day proves that day gone only where nothing left out of
 * the reading could have been it: for every series where the reader left out no record it could not
 * name, apart from the series whose records it named as left out.
 */
import { describe, expect, it } from "vitest";
import { provenSeries } from "../src/calendar/reading.js";

describe("which series a reading's silence speaks for", () => {
  it("every series, where nothing was left out", () => {
    expect(provenSeries({ leftOut: false }, "wheel@x.test")).toBe(true);
    expect(provenSeries({ leftOut: false, leftSeries: [] }, "wheel@x.test")).toBe(true);
  });

  it("every series but the one a left-out record belongs to", () => {
    const reading = { leftOut: false, leftSeries: ["glaze@x.test"] };
    expect(provenSeries(reading, "wheel@x.test")).toBe(true);
    expect(provenSeries(reading, "glaze@x.test")).toBe(false);
  });

  it("no series, where a record was left out that the reader could not name", () => {
    expect(provenSeries({ leftOut: true, leftSeries: ["glaze@x.test"] }, "wheel@x.test")).toBe(false);
  });
});
