/** @vitest-environment jsdom */
import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";
import { fragmentAddress } from "../../src/host/browser/address.js";

const scope = "visit";
const fragment = "#/ohbox/m/a";

describe("when the browser refuses a history write", () => {
  it("keeps the reader usable when a save or a forget is refused", () => {
    const dom = new JSDOM("", { url: "https://mail.test/#/ohbox/m/a" });
    const page = dom.window as unknown as Window;
    page.history.replaceState({ __NA: true }, "");
    const address = fragmentAddress(page);
    address.keepReaderPosition!(scope, fragment, { square: "a", offset: 11 });
    const spy = vi.spyOn(page.history, "replaceState");
    try {
      spy.mockImplementation(() => {
        throw new DOMException("too frequent", "SecurityError");
      });
      expect(() => address.keepReaderPosition!(scope, fragment, { square: "a", offset: 17 })).not.toThrow();
      expect(() => address.forgetReaderPosition!(fragment)).not.toThrow();
      expect(address.readReaderPosition!(scope, fragment)).toEqual({ square: "a", offset: 11 });
      expect((page.history.state as { __NA?: boolean } | null)?.__NA).toBe(true);
    } finally {
      spy.mockRestore();
      page.history.replaceState({ __NA: true }, "");
      dom.window.close();
    }
  });

  it("saves and forgets again once writes are allowed", () => {
    const dom = new JSDOM("", { url: "https://mail.test/#/ohbox/m/a" });
    const page = dom.window as unknown as Window;
    page.history.replaceState({ __NA: true }, "");
    const address = fragmentAddress(page);
    try {
      address.keepReaderPosition!(scope, fragment, { square: "a", offset: 21 });
      expect(address.readReaderPosition!(scope, fragment)).toEqual({ square: "a", offset: 21 });
      address.forgetReaderPosition!(fragment);
      expect(address.readReaderPosition!(scope, fragment)).toBeNull();
      expect((page.history.state as { __NA?: boolean } | null)?.__NA).toBe(true);
    } finally {
      dom.window.close();
    }
  });
});
