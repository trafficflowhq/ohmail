import { describe, expect, it } from "vitest";
import { structureOf } from "../src/adapters/imap-structure.js";

/** The four bytes of "Café" in windows-1252; only that charset decodes them to é. */
const latinBytes = Uint8Array.from([67, 97, 102, 233]);

describe("a parameter name folded onto the next line still picks the charset", () => {
  it("reads the label under a name whose line break came before it", () => {
    const node = structureOf({ type: "text/plain", parameters: { "\r\n Charset": "windows-1252" } });
    expect(node?.params.charset).toBe("windows-1252");
    expect(node?.params["\r\n charset"]).toBe("windows-1252");
    expect(new TextDecoder(node?.params.charset ?? "utf-8").decode(latinBytes)).toBe("Café");
  });

  it("ranks a plain padded name above a folded one whatever the order", () => {
    const node = structureOf({
      type: "text/plain",
      parameters: { "\r\n Charset": "windows-1252", " charset ": "utf-8" },
    });
    expect(node?.params.charset).toBe("utf-8");
    const reversed = structureOf({
      type: "text/plain",
      parameters: { " charset ": "utf-8", "\r\n Charset": "windows-1252" },
    });
    expect(reversed?.params.charset).toBe("utf-8");
  });

  it("does not treat a split word as the name", () => {
    const node = structureOf({ type: "text/plain", parameters: { "char\r\n set": "windows-1252" } });
    expect(node?.params.charset).toBeUndefined();
    expect(node?.params["char\r\n set"]).toBe("windows-1252");
  });
});