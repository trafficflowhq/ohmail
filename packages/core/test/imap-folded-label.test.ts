import { describe, expect, it } from "vitest";
import { structureOf } from "../src/adapters/imap-structure.js";

/** A folded header may break a quoted charset label across a line. */
describe("folded quoted charset label", () => {
  it("strips a double-quoted label folded across a CRLF break and decodes as windows-1252", () => {
    const node = structureOf({
      type: "text/plain",
      encoding: "8bit",
      parameters: { charset: '"\r\n windows-1252"' },
    });
    expect(node?.params.charset).toBe("windows-1252");
    const text = new TextDecoder(node?.params.charset ?? "utf-8").decode(Uint8Array.of(67, 97, 102, 233));
    expect(text).toBe("Caf\u00e9");
  });

  it("strips a single-quoted label folded across a CRLF break and decodes as windows-1252", () => {
    const node = structureOf({
      type: "text/plain",
      encoding: "8bit",
      parameters: { charset: "'windows-1252\r\n\t'" },
    });
    expect(node?.params.charset).toBe("windows-1252");
    const text = new TextDecoder(node?.params.charset ?? "utf-8").decode(Uint8Array.of(67, 97, 102, 233));
    expect(text).toBe("Caf\u00e9");
  });

  it("passes a mismatched quote pair with a fold through byte for byte", () => {
    const node = structureOf({
      type: "text/plain",
      encoding: "8bit",
      parameters: { charset: '"windows-1252\r\n \'' },
    });
    expect(node?.params.charset).toBe('"windows-1252\r\n \'');
  });
});