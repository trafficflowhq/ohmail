import { describe, expect, it } from "vitest";
import { displayAddressee } from "../src/text/idn.js";

/**
 * Ask me again names the sender in its toast; a name that is only whitespace must not
 * leave a gap — the readable address has to come out instead. A real name is kept as sent.
 */
describe("displayAddressee with whitespace-only names", () => {
  it("falls back to the readable address when the name is only spaces, tab and nonbreaking space", () => {
    expect(displayAddressee(" \t\u00a0", "s@xn--bcher-kva.test")).toBe("s@bücher.test");
  });

  it("keeps a real name verbatim, spaces included", () => {
    expect(displayAddressee(" Cedar ", "s@xn--bcher-kva.test")).toBe(" Cedar ");
  });

  it("falls back for an empty, null and undefined name", () => {
    expect(displayAddressee("", "s@xn--bcher-kva.test")).toBe("s@bücher.test");
    expect(displayAddressee(null, "s@xn--bcher-kva.test")).toBe("s@bücher.test");
    expect(displayAddressee(undefined, "s@xn--bcher-kva.test")).toBe("s@bücher.test");
  });
});
