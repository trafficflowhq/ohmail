/**
 * THE ACCENT KEPT. A name only over the limit because the acute is spelled as two pieces (e + a combining mark)
 * fits once composed, so the composed spelling is offered intact; a name already within the limit stays exactly
 * as the sender spelled it, pieces and all.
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

describe("a name over the limit keeps its accent when the composed spelling fits", () => {
  it("offers the composed é when the decomposed name is over the character limit", async () => {
    const w = world();
    await expect(
      saveAttachment(ask("a".repeat(115) + "e\u0301.pdf"), signal(), w.deps),
    ).resolves.toEqual({ saved: "saved" });
    expect(w.offered).toEqual([`${"a".repeat(115)}é.pdf`]);
  });

  it("offers the composed é when the decomposed name is over the byte limit", async () => {
    const w = world();
    await expect(
      saveAttachment(ask("文".repeat(83) + "e\u0301.pdf"), signal(), w.deps),
    ).resolves.toEqual({ saved: "saved" });
    expect(w.offered).toEqual([`${"文".repeat(83)}é.pdf`]);
  });

  it("leaves a fitting name exactly as the sender spelled it", async () => {
    const w = world();
    await expect(saveAttachment(ask("Cafe\u0301.pdf"), signal(), w.deps)).resolves.toEqual({ saved: "saved" });
    expect(w.offered).toEqual(["Cafe\u0301.pdf"]);
  });
});