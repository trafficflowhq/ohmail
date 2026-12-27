import { describe, expect, it } from "vitest";
import { structureOf } from "../src/adapters/imap-structure.js";

/**
 * Decodes like the ingest reader does: the part's charset, UTF-8 when the label is unusable.
 * Kept here to stay clear of the adapter's mail-server imports.
 */
function decodeLikeIngest(node: ReturnType<typeof structureOf>, bytes: number[]): string {
  const charset = node?.params.charset ?? "utf-8";
  try {
    return new TextDecoder(charset).decode(Uint8Array.from(bytes));
  } catch {
    return new TextDecoder("utf-8", { fatal: false }).decode(Uint8Array.from(bytes));
  }
}

describe("a blank charset value must not mask a usable label", () => {
  it("adopts the padded key when the canonical one holds only spaces", () => {
    const node = structureOf({ type: "text/plain", parameters: { CHARSET: "windows-1252", charset: " " } });
    expect(node?.params.charset).toBe("windows-1252");
    expect(decodeLikeIngest(node, [0x43, 0x61, 0x66, 0xe9])).toBe("Caf\u00e9");
  });

  it("adopts a quoted padded key when the canonical one is empty", () => {
    const node = structureOf({ type: "text/plain", parameters: { charset: "", " charset ": '"windows-1252"' } });
    expect(node?.params.charset).toBe("windows-1252");
    expect(decodeLikeIngest(node, [0x43, 0x61, 0x66, 0xe9])).toBe("Caf\u00e9");
  });

  it("takes the last of a padded key a server repeats", () => {
    const node = structureOf({ type: "text/plain", parameters: { " Charset ": "windows-1252", " charset ": "utf-8" } });
    expect(node?.params.charset).toBe("utf-8");
  });

  it("keeps a usable canonical charset over a padded label", () => {
    const node = structureOf({ type: "text/plain", parameters: { charset: "utf-8", " charset ": "windows-1252" } });
    expect(node?.params.charset).toBe("utf-8");
    expect(decodeLikeIngest(node, [0x43, 0x61, 0x66, 0xc3, 0xa9])).toBe("Caf\u00e9");
  });
});