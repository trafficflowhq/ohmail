import { describe, expect, it } from "vitest";
import { displayAddressee } from "../src/text/idn.js";

/**
 * A guest name in the encoded domain spelling over an address in the Unicode spelling is the
 * same person: the repeating name must give way to the readable address, not print the
 * encoded domain beside the decoded one.
 */
describe("displayAddressee when the name and address spell the domain differently", () => {
  it("shows the decoded domain for an encoded name over a Unicode address", () => {
    expect(displayAddressee("team@xn--bcher-kva.example", "team@bücher.example")).toBe("team@bücher.example");
  });

  it("shows the decoded domain for a shouting encoded name over a Unicode address", () => {
    expect(displayAddressee("team@XN--bcher-kva.EXAMPLE", "team@bücher.example")).toBe("team@bücher.example");
  });

  it("keeps a different local part verbatim, spaces included", () => {
    expect(displayAddressee(" Room@xn--bcher-kva.example ", "team@bücher.example")).toBe(
      " Room@xn--bcher-kva.example ",
    );
  });
});
