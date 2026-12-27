/**
 * A one character question is answered by the device alone: the store is never asked. Once the device's
 * pass answered, the empty list IS settled — even though the store's pass stayed idle by design.
 */
import { describe, expect, it } from "vitest";
import { verdictModel } from "../../src/search/verdict.js";

const reading = (text: string) => ({
  text,
  passState: "idle" as const,
  ready: null,
  cause: null,
  filtered: false,
});

const beside = {
  answered: true,
  tookMs: 1,
  atEnd: false,
  atBound: false,
  walked: 0,
};

describe("a finished device search with no mail", () => {
  it("one character and the device answered: settled empty, no counts, nothing matched not", () => {
    const m = verdictModel(reading("x"), beside);
    expect(m.verdict).toEqual({ kind: "device" });
    expect(m.settledEmpty).toBe(true);
    expect(m.counts).toBe(false);
    expect(m.nothingMatched).toBe(false);
  });

  it("two characters keep searching until the store answers", () => {
    const m = verdictModel(reading("xx"), beside);
    expect(m.verdict).toEqual({ kind: "searching" });
    expect(m.settledEmpty).toBe(false);
  });
});
