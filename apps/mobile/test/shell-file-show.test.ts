/**
 * A LETTER'S FILE, LOOKED AT ON THE PHONE. The page names a part by its id and nothing more crosses. Native fetches
 * the part's own bytes through the HTTP door, and only a type on the list (a PDF, a picture, plain text) is opened, in
 * the system's own viewer (Android's through a read grant on a file of the app's cache, the iPhone's Quick Look). The
 * cached copy is removed once the viewer is done, whatever it answered. The page never fetches the bytes to look at
 * them and frames no PDF.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readRequest } from "../src/shell/bridge-kinds";
import { SHOWN_TYPES, showAttachment, type FileShowDeps } from "../src/shell/file-show";

const SCOPE = "p0123456789abcdef0123456789abcdef";
const signal = () => new AbortController().signal;
const ask = (attachmentId: string) => ({ scope: SCOPE, attachmentId });

function world(answer: { status: number; type: string | null; bytes: Uint8Array; name?: string | null } | { refused: string }, viewer: "shown" | "noViewer" | Error = "shown") {
  const asked: string[] = [];
  const cached: { bytes: Uint8Array; name: string }[] = [];
  const shown: { at: string; mime: string }[] = [];
  const removed: string[] = [];
  const deps: FileShowDeps = {
    http: { file: async (scope, id) => { asked.push(`${scope} ${id}`); return "refused" in answer ? answer : { ...answer, name: answer.name ?? null }; } },
    cache: async (bytes, name) => { cached.push({ bytes, name }); return `cache/shown/${cached.length}/${name}`; },
    show: async (at, mime) => {
      shown.push({ at, mime });
      if (viewer instanceof Error) throw viewer;
      return viewer;
    },
    remove: async (at) => { removed.push(at); },
  };
  return { deps, asked, cached, shown, removed };
}

describe("the look kind at the bridge's guard", () => {
  const raw = (fields: object) => ({ kind: "file.show", id: 1, epoch: "e1", ...fields });
  it("admits a part by id in the mail app, and refuses a step, a path, or the calendar's app", () => {
    expect(readRequest(raw(ask("att-1")), "ohmail")).not.toHaveProperty("refused");
    for (const id of ["..", ".", "a/b", "%2e%2e", "", "x".repeat(300)]) {
      expect(readRequest(raw(ask(id)), "ohmail"), id).toHaveProperty("refused");
    }
    expect(readRequest(raw(ask("att-1")), "ohcal")).toHaveProperty("refused");
  });
});

describe("looking at a part", () => {
  it("opens a PDF in the system's viewer from the exact bytes, and removes the copy when the viewer is done", async () => {
    const pdf = Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0xff, 0x00]);
    const w = world({ status: 200, type: "application/pdf; name=x.pdf", bytes: pdf });
    await expect(showAttachment(ask("att-1"), signal(), w.deps)).resolves.toEqual({ shown: "shown" });
    expect(w.asked).toEqual([`${SCOPE} att-1`]);
    expect([...w.cached[0]!.bytes]).toEqual([...pdf]);
    expect(w.cached[0]!.name, "a part with no name of its own is named by its type").toBe("attachment.pdf");
    expect(w.shown).toEqual([{ at: "cache/shown/1/attachment.pdf", mime: "application/pdf" }]);
    expect(w.removed).toEqual(["cache/shown/1/attachment.pdf"]);
  });

  it("shows the viewer the name the sender gave the file, made plain, with the type's own extension", async () => {
    for (const [name, type, want] of [
      ["Invoice März.pdf", "application/pdf", "Invoice März.pdf"],
      ["../../evil\u202Efdp.exe", "application/pdf", "evilfdp.exe.pdf"],
      ["photo", "image/jpeg", "photo.jpg"],
    ] as const) {
      const w = world({ status: 200, type, bytes: Uint8Array.from([1]), name });
      await showAttachment(ask("att-1"), signal(), w.deps);
      expect(w.cached[0]!.name, name).toBe(want);
    }
  });

  it("opens only the listed types: a page, a program or an unnamed type is refused before anything is written", async () => {
    for (const type of ["text/html", "application/x-msdownload", "image/svg+xml", "application/octet-stream", null]) {
      const w = world({ status: 200, type, bytes: Uint8Array.from([1, 2, 3]) });
      await expect(showAttachment(ask("att-1"), signal(), w.deps), String(type)).resolves.toEqual({ shown: "refused" });
      expect(w.cached).toEqual([]);
      expect(w.shown).toEqual([]);
    }
    expect([...SHOWN_TYPES.keys()].sort()).toEqual(
      ["application/pdf", "image/gif", "image/heic", "image/heif", "image/jpeg", "image/png", "image/webp", "text/plain"],
    );
  });

  it("removes the copy when no viewer takes it or the viewer fails, and writes nothing for a refused fetch", async () => {
    const none = world({ status: 200, type: "image/png", bytes: Uint8Array.from([1]) }, "noViewer");
    await expect(showAttachment(ask("att-1"), signal(), none.deps)).resolves.toEqual({ shown: "failed" });
    expect(none.removed).toEqual(["cache/shown/1/attachment.png"]);
    const broke = world({ status: 200, type: "image/png", bytes: Uint8Array.from([1]) }, new Error("no activity"));
    await expect(showAttachment(ask("att-1"), signal(), broke.deps)).resolves.toEqual({ shown: "failed" });
    expect(broke.removed).toEqual(["cache/shown/1/attachment.png"]);
    for (const answer of [{ refused: "foreignScope" }, { status: 404, type: null, bytes: new Uint8Array(0) }]) {
      const w = world(answer);
      await expect(showAttachment(ask("att-1"), signal(), w.deps)).resolves.toEqual({ shown: "failed" });
      expect(w.cached).toEqual([]);
    }
  });

  it("refuses a malformed id without asking the door", async () => {
    const w = world({ status: 200, type: "application/pdf", bytes: new Uint8Array(1) });
    await expect(showAttachment(ask("../x"), signal(), w.deps)).resolves.toEqual({ shown: "failed" });
    expect(w.asked).toEqual([]);
  });
});

describe("the page's look", () => {
  it("asks native to open a listed type by the part's id alone, and leaves every other type to Save", async () => {
    const { phoneLook } = await import("../web/src/file-shell");
    const asked: { kind: string; ask: unknown }[] = [];
    const bridge = { request: async (kind: string, ask: unknown) => { asked.push({ kind, ask }); return { shown: "shown" }; } };
    const look = phoneLook(bridge as never, SCOPE);
    look("m1", "att-7");
    expect(asked).toEqual([{ kind: "file.show", ask: { scope: SCOPE, attachmentId: "att-7" } }]);
    expect(look.shows?.("application/pdf; name=a.pdf")).toBe(true);
    expect(look.shows?.("image/png")).toBe(true);
    expect(look.shows?.("text/html")).toBe(false);
    expect(look.shows?.("image/svg+xml")).toBe(false);
  });

  it("reports native refusal, viewer failure and bridge failure to the reader", async () => {
    const { phoneLook } = await import("../web/src/file-shell");
    for (const shown of ["failed", "refused", "shown"] as const) {
      const look = phoneLook({ request: async () => ({ shown }) } as never, SCOPE);
      expect(await look("m1", "att-7")).toBe(shown === "shown");
    }
    const look = phoneLook({ request: async () => { throw new Error("Bridge closed"); } }, SCOPE);
    expect(await look("m1", "att-7")).toBe(false);
  });

  it("is the mail page's reader look, so a PDF is opened again on the phone", () => {
    const mounted = readFileSync(fileURLToPath(new URL("../web/src/mounted.ohmail.ts", import.meta.url)), "utf8");
    expect(mounted).toMatch(/mailReader\(\{ body: interrupted \? restoredBody\(interrupted\) : letterBody, look: phoneLook\(bridge, config\.scope\) \}\)/);
  });
});
