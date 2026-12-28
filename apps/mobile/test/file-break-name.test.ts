/**
 * A LETTER'S FILE NAME ENDING IN AN INVISIBLE BREAK: the break is dropped with the other unsafe characters, so the
 * extension stays and the name reaches the cache plain; a lone break falls back to the plain name.
 */
import { describe, expect, it } from "vitest";
import { cleanFileName } from "../src/shell/file-save";
import { showAttachment, type FileShowDeps } from "../src/shell/file-show";

const SCOPE = "p0123456789abcdef0123456789abcdef";
const signal = () => new AbortController().signal;
const ask = (attachmentId: string) => ({ scope: SCOPE, attachmentId });

function world(answer: { status: number; type: string; bytes: Uint8Array; name: string | null }) {
  const cached: string[] = [];
  const deps: FileShowDeps = {
    http: { file: async () => ({ ...answer }) },
    cache: async (_bytes, name) => {
      cached.push(name);
      return `cache/shown/${cached.length}`;
    },
    show: async () => "shown",
    remove: async () => {},
  };
  return { deps, cached };
}

describe("a name ending in an invisible break", () => {
  it("drops the break so the extension stays, and falls back when nothing else was there", () => {
    expect(cleanFileName("Buch.pdf\u200b")).toBe("Buch.pdf");
    expect(cleanFileName("\u2060")).toBe("attachment");
  });

  it("caches a shown PDF under the plain name, extension once", async () => {
    const w = world({ status: 200, type: "application/pdf", bytes: Uint8Array.from([1]), name: "Buch.pdf\u200b" });
    await expect(showAttachment(ask("att-1"), signal(), w.deps)).resolves.toEqual({ shown: "shown" });
    expect(w.cached).toEqual(["Buch.pdf"]);
  });

  it("keeps the joiners that change the letters", () => {
    const joined = `Team${String.fromCodePoint(0x1f469, 0x200d, 0x1f4bb)}.PDF`;
    expect(cleanFileName(joined)).toBe(joined);
  });
});