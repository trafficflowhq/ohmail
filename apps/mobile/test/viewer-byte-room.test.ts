/**
 * A LETTER'S FILE, LOOKED AT ON THE PHONE, WITH A LONG NAME: the cache keeps a file under a name of at most 255
 * UTF-8 bytes, so the cached copy's name is cut to fit, never cutting a character in half, and keeps its extension.
 */
import { describe, expect, it } from "vitest";
import { showAttachment, type FileShowDeps } from "../src/shell/file-show";

const SCOPE = "p0123456789abcdef0123456789abcdef";
const signal = () => new AbortController().signal;
const ask = (attachmentId: string) => ({ scope: SCOPE, attachmentId });
const NAME_BYTES = 255;

function world(answer: { status: number; type: string; bytes: Uint8Array; name: string | null }, viewer: "shown" | "noViewer" = "shown") {
  const cached: string[] = [];
  const shown: string[] = [];
  const removed: string[] = [];
  const deps: FileShowDeps = {
    http: { file: async () => ({ ...answer }) },
    cache: async (bytes, name) => {
      const size = new TextEncoder().encode(name).length;
      if (size > NAME_BYTES) throw new Error(`name too long: ${size}`);
      cached.push(name);
      return `cache/shown/${cached.length}`;
    },
    show: async (at, mime) => {
      shown.push(`${at} ${mime}`);
      return viewer;
    },
    remove: async (at) => { removed.push(at); },
  };
  return { deps, cached, shown, removed };
}

describe("a long name at the cache", () => {
  it("cuts the long stem so the cached name fits, whole characters kept, the type's own extension last", async () => {
    for (const name of [`${"界".repeat(90)}.pdf`, "界".repeat(84)]) {
      const w = world({ status: 200, type: "application/pdf", bytes: Uint8Array.from([1]), name });
      await expect(showAttachment(ask("att-1"), signal(), w.deps)).resolves.toEqual({ shown: "shown" });
      expect(w.cached, name).toEqual(["界".repeat(83) + ".pdf"]);
      expect(w.shown).toEqual(["cache/shown/1 application/pdf"]);
      expect(w.removed).toEqual(["cache/shown/1"]);
    }
  });

  it("still opens a PDF in the system's viewer from the exact bytes", async () => {
    const w = world({ status: 200, type: "application/pdf", bytes: Uint8Array.from([1]), name: null });
    await expect(showAttachment(ask("att-1"), signal(), w.deps)).resolves.toEqual({ shown: "shown" });
    expect(w.cached).toEqual(["attachment.pdf"]);
    expect(w.shown).toEqual(["cache/shown/1 application/pdf"]);
  });
});