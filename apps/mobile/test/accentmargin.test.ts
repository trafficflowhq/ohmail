/**
 * THE LAST ACCENT KEPT WHEN A SHORTENING HAPPENS. A name still over the limit after composing (or over the byte
 * limit) is cut with the accent composed: the stem keeps the é, not the bare e with its combining mark dropped.
 * A fitting name is still offered exactly as the sender spelled it.
 */
import { describe, expect, it } from "vitest";
import { saveAttachment, type FileSaveDeps } from "../src/shell/file-save";

const SCOPE = "p0123456789abcdef0123456789abcdef";

function world() {
  const offered: string[] = [];
  const deps: FileSaveDeps = {
    http: { file: async () => ({ status: 200, type: "application/pdf", name: null, bytes: new Uint8Array(1) }) },
    cache: async () => "cache/1",
    pick: async (_cached, name) => { offered.push(name); return "saved" as const; },
    remove: async () => {},
  };
  return { deps, offered };
}

const ask = (filename: string) => ({ scope: SCOPE, attachmentId: "att-1", filename });
const signal = () => new AbortController().signal;

describe("a name that must be shortened keeps its last accent composed", () => {
  it("cuts to a stem ending in the composed é past the character limit", async () => {
    const w = world();
    await expect(
      saveAttachment(ask("a".repeat(115) + "e\u0301x.pdf"), signal(), w.deps),
    ).resolves.toEqual({ saved: "saved" });
    expect(w.offered).toEqual([`${"a".repeat(115)}é.pdf`]);
  });

  it("cuts to a stem ending in the composed é past the byte limit", async () => {
    const w = world();
    await expect(
      saveAttachment(ask("文".repeat(83) + "e\u0301x.pdf"), signal(), w.deps),
    ).resolves.toEqual({ saved: "saved" });
    expect(w.offered).toEqual([`${"文".repeat(83)}é.pdf`]);
  });

  it("leaves a fitting name exactly as the sender spelled it", async () => {
    const w = world();
    await expect(saveAttachment(ask("Cafe\u0301.pdf"), signal(), w.deps)).resolves.toEqual({ saved: "saved" });
    expect(w.offered).toEqual(["Cafe\u0301.pdf"]);
  });
});