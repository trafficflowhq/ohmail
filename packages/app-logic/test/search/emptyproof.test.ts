/**
 * An archive transport that returns unavailable and a device pass that never ran: no answer exists at all, so
 * the list must not be claimed settled empty — that would say "nothing matched" without any search result.
 */
import { describe, expect, it } from "vitest";
import { verdictModel } from "../../src/search/verdict.js";

const reading = {
  text: "",
  passState: "unavailable" as const,
  ready: null,
  cause: null,
  filtered: true,
};

describe("an unavailable archive with a filter and no words", () => {
  it("a device pass that never ran is not settled empty", () => {
    const m = verdictModel(reading, {
      answered: false,
      tookMs: 0,
      atEnd: false,
      atBound: false,
      walked: 0,
    });
    expect(m.verdict).toEqual({ kind: "noStore" });
    expect(m.settledEmpty).toBe(false);
    expect(m.nothingMatched).toBe(false);
  });

  it("once the device walk answered, the same state settles empty", () => {
    const m = verdictModel(reading, {
      answered: true,
      tookMs: 0,
      atEnd: false,
      atBound: false,
      walked: 0,
    });
    expect(m.settledEmpty).toBe(true);
    expect(m.nothingMatched).toBe(false);
  });
});
