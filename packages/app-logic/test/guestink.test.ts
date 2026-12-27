import { describe, expect, it } from "vitest";
import { displayAddressee } from "../src/text/idn.js";

/**
 * A calendar invitation can name a guest with nothing but invisible marks; such a name must not
 * leave a gap between commas — the readable address comes out instead. A name with real words in
 * it keeps the original string, spaces and joiners included.
 */
describe("displayAddressee with invisible-only names", () => {
  it("falls back to the readable address for zero-width space", () => {
    expect(displayAddressee("\u200b", "s@xn--bcher-kva.test")).toBe("s@bücher.test");
  });

  it("falls back to the readable address for space, LRM, RLM and space", () => {
    expect(displayAddressee(" \u200e\u200f ", "s@xn--bcher-kva.test")).toBe("s@bücher.test");
  });

  it("keeps a name with words verbatim, both spaces and the joiner included", () => {
    expect(displayAddressee(" A\u200dB ", "s@xn--bcher-kva.test")).toBe(" A\u200dB ");
  });
});
