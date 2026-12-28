import { describe, expect, it } from "vitest";
import { compoundWords } from "../src/message-search.js";

/** A prefix of team subdomains, then two more runs: one over the budget, one that may fit. */
function report(prefixCount: number): string {
  const prefix = Array.from({ length: prefixCount }, (_, i) => `team${i}.example`).join(" ");
  return `${prefix} north.harbour.example invoice.example`;
}

describe("compoundWords after one run exceeds the remaining word budget", () => {
  it("skips the run over the budget and still fits a later one", () => {
    const prefix = Array.from({ length: 126 }, (_, i) => `team${i}.example`).join(" ");
    const result = compoundWords(report(126));
    expect(result).toBe(`${compoundWords(prefix)} invoice example`);
    const distinct = new Set(result.toLowerCase().split(" ").filter((w) => w !== ""));
    expect(distinct.size).toBe(128);
  });

  it("the first fitting run still wins over the one after it", () => {
    const prefix = Array.from({ length: 125 }, (_, i) => `team${i}.example`).join(" ");
    expect(compoundWords(report(125))).toBe(`${compoundWords(prefix)} north harbour example`);
  });
});