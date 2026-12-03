/**
 * The consent read's appearance field, normalised: the server stores and answers the look as 'ohmarchy', which
 * reads as mono; anything else is "never chosen".
 */
import { describe, expect, it } from "vitest";
import { themeFaceOfWire } from "../../src/consent/consent-state.js";

describe("the consent read's look", () => {
  it("reads the stored name as mono, and anything unknown as no choice", () => {
    expect(themeFaceOfWire("ohmarchy")).toBe("mono");
    expect(themeFaceOfWire("mono")).toBe("mono");
    expect(themeFaceOfWire("paper")).toBe("paper");
    expect(themeFaceOfWire("tiling")).toBeNull();
    expect(themeFaceOfWire(null)).toBeNull();
  });
});
