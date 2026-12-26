/**
 * THE PICKER'S BYTE ROOM. The phone's file name limit counts UTF-8 bytes, so a long sender's name offered to the
 * picker is cut at whole characters with the extension kept; a name already within the limit passes as it is.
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
const utf8Bytes = (name: string) => new TextEncoder().encode(name).length;

describe("the name offered to the picker stays within the phone's byte limit", () => {
  it("cuts a long CJK name at whole characters, keeping the extension", async () => {
    const w = world();
    await expect(saveAttachment(ask("界".repeat(90) + ".pdf"), signal(), w.deps)).resolves.toEqual({ saved: "saved" });
    await expect(saveAttachment(ask("界".repeat(83) + "😀.pdf"), signal(), w.deps)).resolves.toEqual({ saved: "saved" });
    expect(w.offered).toEqual(["界".repeat(83) + ".pdf", "界".repeat(83) + ".pdf"]);
  });

  it("passes a name already within the limit unchanged", async () => {
    const name = "界".repeat(82) + "😀.pdf";
    const w = world();
    await expect(saveAttachment(ask(name), signal(), w.deps)).resolves.toEqual({ saved: "saved" });
    expect(utf8Bytes(name)).toBe(254);
    expect(w.offered).toEqual([name]);
  });
});