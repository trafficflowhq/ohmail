/**
 * A FILTER WITH NO WORDS whose pass timed out and whose device pass never answered has no search answer at all:
 * it must not announce "nothing matched" while the store stayed silent.
 */
import { describe, expect, it } from "vitest";
import { verdictModel } from "../../src/search/verdict.js";

const reading = (text: string) => ({
  text,
  passState: "unanswered" as const,
  ready: null,
  cause: "timeout",
  filtered: true,
});

describe("a timeout question with no answer anywhere", () => {
  it("a filter with no words and no device answer claims nothing matched not", () => {
    const m = verdictModel(reading(""), {
      answered: false,
      tookMs: 0,
      atEnd: false,
      atBound: false,
      walked: 0,
    });
    expect(m.verdict).toEqual({ kind: "unanswered", refused: false });
    expect(m.settledEmpty).toBe(false);
    expect(m.nothingMatched).toBe(false);
  });

  it("CONTROL: the same timeout with a question the device answered stays settled empty", () => {
    const m = verdictModel(reading("receipt"), {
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
