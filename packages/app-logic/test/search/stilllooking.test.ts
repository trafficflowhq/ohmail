/**
 * A walk still reading: an inexact count with pages left says "looking", not "nothing matched". Only an exact
 * zero from a finished walk earns the title.
 */
import { describe, expect, it } from "vitest";
import { verdictModel } from "../../src/search/verdict.js";

const ready = (totalExact: boolean) => ({
  total: 0,
  grouped: true,
  totalExact,
  about: null,
  tier: "exact" as const,
  ms: null,
  bounded: false,
  indexed: null,
  facets: null,
  facetsExact: false,
  importing: false,
  fromMirror: false,
  waitedMs: null,
});

const reading = (text: string, filtered: boolean) => ({
  text,
  passState: "ready" as const,
  ready: ready(false),
  cause: null,
  filtered,
});

describe("an unfinished unread search with more pages", () => {
  it("says the store owns its verdict while the walk still reads: counts, not settled empty", () => {
    const walking = { answered: true, tookMs: 1, atEnd: false, atBound: true, walked: 50 };
    const withWords = verdictModel(reading("bill", false), walking);
    expect(withWords.counts).toBe(true);
    expect(withWords.settledEmpty).toBe(false);
    expect(withWords.nothingMatched).toBe(false);
    expect(withWords.bounded).toBe(50);
    const wordless = verdictModel(reading("", true), { ...walking, answered: false });
    expect(wordless.counts).toBe(true);
    expect(wordless.settledEmpty).toBe(false);
    expect(wordless.nothingMatched).toBe(false);
    expect(wordless.bounded).toBe(50);
  });

  it("says nothing matched only for an exact zero the walk finished", () => {
    const m = verdictModel(
      { text: "", passState: "ready", ready: ready(true), cause: null, filtered: true },
      { answered: false, tookMs: 1, atEnd: true, atBound: false, walked: 50 },
    );
    expect(m.nothingMatched).toBe(true);
    expect(m.bounded).toBeNull();
  });
});
