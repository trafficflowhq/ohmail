import { describe, it, expect } from "vitest";
import { baseSubject, opensWithForwardPrefix } from "../src/reply-subject.js";

/**
 * A stranger writes any subject they like. One that opens with a known prefix, then a long run of
 * spaces and NO colon, must not hold the reading of the letter: two adjacent space runs share it
 * between them, so the work grows with the square of its length. The uncut line comes from
 * quotedOriginal in correspondent.ts — a "Subject:" within a letter's first 32,768 signs.
 */

const LIMIT_MS = 250;

function timed<T>(fn: () => T): { value: T; ms: number } {
  const start = performance.now();
  const value = fn();
  return { value, ms: performance.now() - start };
}

describe("a long space run with no colon is answered at once", () => {
  it("a prefix followed by a very long run of spaces and no colon is answered at once", () => {
    const longRun = " ".repeat(64_000);
    const hostile = [
      `Re${longRun}x`,
      `RE[2]${longRun}`,
      `Antw.${longRun}[`,
      `转发${"\t".repeat(64_000)}`,
    ];
    for (const subject of hostile) {
      const base = timed(() => baseSubject(subject));
      expect(base.ms, `baseSubject spent ${base.ms.toFixed(1)} ms on a long space run`)
        .toBeLessThan(LIMIT_MS);
      expect(base.value).toBe(subject.trim());
      const lead = timed(() => opensWithForwardPrefix(subject));
      expect(lead.ms, `opensWithForwardPrefix spent ${lead.ms.toFixed(1)} ms on a long space run`)
        .toBeLessThan(LIMIT_MS);
    }
  });
});

describe("every shape the anatomy names is still stripped", () => {
  it("dot, count, space before the colon, fullwidth colon, and mixed stacks", () => {
    const stripped: Array<[string, string]> = [
      ["Re: x", "x"],
      ["RE : x", "x"],
      ["Re[2]: x", "x"],
      ["RE [2] : x", "x"],
      ["Antw.: x", "x"],
      ["Antw. [3] : x", "x"],
      ["AW: Re: WG: x", "x"],
      ["回复：x", "x"],
      ["Fwd:x", "x"],
    ];
    for (const [subject, expected] of stripped) {
      expect(baseSubject(subject), subject).toBe(expected);
    }
  });
});

describe("what is no prefix stays", () => {
  it("looks like a prefix but is not one — unchanged", () => {
    const untouched = [
      "Regarding: x",
      "Re x",
      "Re[x]: y",
      "Re[2] x",
      "Item: x",
      "[2] Re: x",
      "",
    ];
    for (const subject of untouched) {
      expect(baseSubject(subject), JSON.stringify(subject)).toBe(subject.trim());
    }
  });
});

describe("the leading token still decides a forward", () => {
  it("unambiguous forwards are forwards, replies and ambiguous tokens are not", () => {
    expect(opensWithForwardPrefix("Fwd: Re: x")).toBe(true);
    expect(opensWithForwardPrefix("WG [2] : x")).toBe(true);
    expect(opensWithForwardPrefix("转发：x")).toBe(true);
    expect(opensWithForwardPrefix("Re: Fwd: x")).toBe(false);
    expect(opensWithForwardPrefix("VS: x")).toBe(false);
    expect(opensWithForwardPrefix("Fwd x")).toBe(false);
  });
});