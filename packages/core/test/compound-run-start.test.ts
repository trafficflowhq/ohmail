import { describe, expect, it } from "vitest";

import { compoundForms } from "../src/search-rank.js";

describe("compoundForms run start", () => {
  it("does not retry from every suffix of a long plain word", () => {
    // A long tracking-like run: without a run-start boundary the scanner retries at every suffix.
    const text = "x".repeat(16000) + " Büro.A-7/D-U-N-S d-u-n-s a--x.y";
    const started = performance.now();
    const forms = compoundForms(text);
    const took = performance.now() - started;
    expect(took).toBeLessThan(100);
    expect(forms).toEqual(["büro.a-7", "d-u-n-s", "x.y"]);
  });

  it("keeps a slash-joined pair out of the terms", () => {
    expect(compoundForms("standalone and/or")).toEqual([]);
  });
});