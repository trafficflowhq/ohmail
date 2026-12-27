import { describe, expect, it } from "vitest";
import { structureOf } from "../src/adapters/imap-structure.js";

/** A server may wrap the charset label in a matching pair of single or double quotes. */
describe("quoted charset label with mixed delimiter styles", () => {
  it("strips a padded double-quoted label and decodes as windows-1252", () => {
    const node = structureOf({
      type: "text/plain",
      encoding: "8bit",
      parameters: { charset: '" windows-1252\t"' },
    });
    expect(node?.params.charset).toBe("windows-1252");
    const text = new TextDecoder(node?.params.charset ?? "utf-8").decode(Uint8Array.of(67, 97, 102, 233));
    expect(text).toBe("Caf\u00e9");
  });

  it("strips a single-quoted label and decodes as windows-1252", () => {
    const node = structureOf({
      type: "text/plain",
      encoding: "8bit",
      parameters: { charset: "'windows-1252'" },
    });
    expect(node?.params.charset).toBe("windows-1252");
    const text = new TextDecoder(node?.params.charset ?? "utf-8").decode(Uint8Array.of(67, 97, 102, 233));
    expect(text).toBe("Caf\u00e9");
  });

  it("passes a mismatched quote pair through byte for byte", () => {
    const node = structureOf({
      type: "text/plain",
      encoding: "8bit",
      parameters: { charset: "\"windows-1252'" },
    });
    expect(node?.params.charset).toBe("\"windows-1252'");
  });

  it("keeps canonical charset over a quoted padded key", () => {
    const node = structureOf({
      type: "text/plain",
      parameters: {
        " Charset\t": "'windows-1252'",
        charset: "utf-8",
        name: " a.txt ",
      },
    });
    expect(node?.params.charset).toBe("utf-8");
    expect(node?.params.name).toBe(" a.txt ");
  });

  it("adopts a quoted value from the padded key when canonical is absent", () => {
    const node = structureOf({
      type: "text/plain",
      parameters: { " Charset\t": '" windows-1252\t"' },
    });
    expect(node?.params.charset).toBe("windows-1252");
  });
});