import { describe, expect, it } from "vitest";
import { displayAddressee } from "../src/text/idn.js";

/**
 * A guest whose name field merely repeats the address must not show the encoded domain twice:
 * the name gives way to the readable address, exactly as the list comparison already does.
 */
describe("displayAddressee when the name repeats the address", () => {
  it("shows the decoded domain for a name that is the address", () => {
    expect(displayAddressee("team@xn--bcher-kva.example", "team@xn--bcher-kva.example")).toBe(
      "team@bücher.example",
    );
  });

  it("shows the decoded domain for the address wrapped in spaces", () => {
    expect(displayAddressee(" team@xn--bcher-kva.example ", "team@xn--bcher-kva.example")).toBe(
      "team@bücher.example",
    );
  });

  it("keeps a different address-shaped name verbatim, spaces included", () => {
    expect(displayAddressee(" room@xn--bcher-kva.example ", "team@xn--bcher-kva.example")).toBe(
      " room@xn--bcher-kva.example ",
    );
  });
});
