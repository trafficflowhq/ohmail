import { describe, expect, it } from "vitest";
import { structureOf } from "../src/adapters/imap-structure.js";

/**
 * Decodes like the ingest reader does: the part's charset, UTF-8 when the label is unusable.
 * Copied from the sister test to stay clear of the adapter's mail-server imports.
 */
function decodeLikeIngest(node: ReturnType<typeof structureOf>, bytes: number[]): string {
  const charset = node?.params.charset ?? "utf-8";
  try {
    return new TextDecoder(charset).decode(Uint8Array.from(bytes));
  } catch {
    return new TextDecoder("utf-8", { fatal: false }).decode(Uint8Array.from(bytes));
  }
}

describe("a folded blank charset must not outrank a real charset", () => {
  it("adopts the padded label when the canonical value folds to blanks", () => {
    const node = structureOf({
      type: "text/plain",
      parameters: { " charset ": "windows-1252", charset: "\r\n\t" },
    });
    expect(node?.params.charset).toBe("windows-1252");
    expect(decodeLikeIngest(node, [67, 97, 102, 233])).toBe("Café");
  });

  it("adopts the padded label when the canonical value is blanks around a newline", () => {
    const node = structureOf({
      type: "text/plain",
      parameters: { CHARSET: "windows-1252", charset: " \n " },
    });
    expect(node?.params.charset).toBe("windows-1252");
    expect(decodeLikeIngest(node, [67, 97, 102, 233])).toBe("Café");
  });

  it("still reads a quoted canonical value folded across lines", () => {
    const node = structureOf({
      type: "text/plain",
      parameters: { " charset ": "windows-1252", charset: '"\r\n utf-8"' },
    });
    expect(node?.params.charset).toBe("utf-8");
    expect(decodeLikeIngest(node, [67, 97, 102, 195, 169])).toBe("Café");
  });

  it("reads a parameter name with a very long run of blanks inside it in one pass", () => {
    const long = `a${" ".repeat(200_000)}b`;
    const node = structureOf({ type: "text/plain", parameters: { [long]: "x", charset: "utf-8" } });
    expect(node?.params.charset).toBe("utf-8");
  });
});
