/**
 * A WALK THE STORE CUT SHORT is not finished for a reason the screen names: its pages ran out of the store's time (or
 * its searches were all busy) and were asked again until the walk's bound. It is never "nothing matches".
 */
import { describe, expect, it } from "vitest";
import { STORE_CUT_SHORT } from "@ohmail/client-engine";
import { verdictModel } from "../../src/search/verdict.js";

const beside = { answered: true, tookMs: 3, atEnd: false, atBound: true, walked: 0 };
const reading = (cause: string | null) => ({
  text: "inv-209900123.pdf",
  passState: "unfinished" as const,
  ready: null,
  cause,
  filtered: false,
});

describe("a walk the store cut short", () => {
  it("is not finished, said as cut short, never as nothing matched", () => {
    const m = verdictModel(reading(STORE_CUT_SHORT), beside);
    expect(m.verdict).toEqual({ kind: "unfinished" });
    expect(m.cutShort).toBe(true);
    expect(m.nothingMatched).toBe(false);
    expect(m.bounded).toBe(0);
  });

  it("CONTROL: an empty walk the store answered whole is not cut short", () => {
    expect(verdictModel(reading(null), beside).cutShort).toBe(false);
    expect(verdictModel({ ...reading(STORE_CUT_SHORT), passState: "ready" }, beside).cutShort).toBe(false);
  });
});
