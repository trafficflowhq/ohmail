import type { AttachmentWire } from "@ohmail/wire";
import { describe, it, expect } from "vitest";
import { OhmailEngine, type StagedPreview } from "../src/engine.js";
import { MutationRejectedError } from "../src/types.js";
import type { EngineAdapter } from "../src/adapters/adapter.js";

/**
 * THE DESKTOP'S PREVIEW HOLDS NO IMAGE BYTE: `stageAttachment` takes the shell's answer — a URL on
 * its preview scheme, the capped text, or "too large" — and the URL is the ledger's like any minted
 * one, so every release path (the message released, room made for another file, the engine torn down)
 * calls the shell's release exactly once. The overlay closing is none of them: the file stays for its tile and its save. Nothing is fetched into this document.
 */

function wire(id: string, contentType: string, contentId: string | null = null): AttachmentWire {
  return { id, filename: `${id}.bin`, contentType, sizeBytes: 40 * 1024 * 1024, inline: contentId !== null, contentId, messageId: "m1" } as AttachmentWire;
}

function makeEngine(fetched: string[], parts = [wire("a1", "image/png"), wire("t1", "text/plain")]): OhmailEngine {
  const adapter: EngineAdapter = {
    sync: async () => ({ changes: [], cursor: "1", hasMore: false }) as never,
    mutate: async () => ({ changes: [], seq: null }),
    withdrawSend: async () => ({ outcome: "unsupported" as const }),
    fetchBody: async () => null,
    listAttachments: async () => parts,
    fetchAttachment: async (id) => { fetched.push(id); return new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }); },
  };
  return new OhmailEngine({ adapter });
}

function itemOf(engine: OhmailEngine, id: string) {
  const held = engine.attachmentsOf("m1", { includeInlineParts: true });
  return held.state === "ready" ? held.items.find((i) => i.id === id) : undefined;
}

function staged(url: string, released: string[]): StagedPreview {
  return { kind: "url", url, size: 4, release: () => released.push(url) };
}

describe("stageAttachment — a preview by id", () => {
  it("an image is ready with the shell's URL and no bytes; it stays past the overlay and goes once with its letter", async () => {
    const fetched: string[] = [];
    const released: string[] = [];
    const engine = makeEngine(fetched);
    await engine.loadAttachments("m1");
    let during: string | undefined;
    await engine.stageAttachment("m1", "a1", async () => {
      during = itemOf(engine, "a1")?.state;
      return staged("attachment-preview://localhost/aa", released);
    });
    expect(during).toBe("loading");
    expect(itemOf(engine, "a1")).toMatchObject({ state: "ready", objectUrl: "attachment-preview://localhost/aa" });
    expect(engine.attachmentBlobOf("m1", "a1")).toBeUndefined();
    expect(fetched).toEqual([]);
    // A second ask while ready asks the shell nothing.
    let asked = 0;
    await engine.stageAttachment("m1", "a1", async () => { asked += 1; return staged("x", released); });
    expect(asked).toBe(0);
    engine.releasePreviews("m1");
    expect(released).toEqual([]);
    expect(itemOf(engine, "a1")).toMatchObject({ state: "ready", objectUrl: "attachment-preview://localhost/aa" });
    engine.releaseAttachments("m1");
    engine.releaseAttachments("m1");
    expect(released).toEqual(["attachment-preview://localhost/aa"]);
  });

  it("a message's release and a teardown release staged previews too", async () => {
    const released: string[] = [];
    const engine = makeEngine([]);
    await engine.loadAttachments("m1");
    await engine.stageAttachment("m1", "a1", async () => staged("u1", released));
    engine.releaseAttachments("m1");
    expect(released).toEqual(["u1"]);
    await engine.loadAttachments("m1");
    await engine.stageAttachment("m1", "a1", async () => staged("u2", released));
    engine.releaseAllAttachments();
    expect(released).toEqual(["u1", "u2"]);
  });

  it("a preview released while the shell staged it is released as soon as it lands", async () => {
    const released: string[] = [];
    const engine = makeEngine([]);
    await engine.loadAttachments("m1");
    let land: () => void = () => {};
    const flight = engine.stageAttachment("m1", "a1", () => new Promise<StagedPreview>((r) => { land = () => r(staged("late", released)); }));
    engine.releaseAttachments("m1");
    // Whoever waited is told at once; the staged file goes when the shell is done with it.
    await flight;
    expect(released).toEqual([]);
    land();
    await new Promise((done) => setTimeout(done, 0));
    expect(released).toEqual(["late"]);
  });

  it("text arrives as the capped blob; over the cap it is previewTooLarge and nothing is held", async () => {
    const engine = makeEngine([]);
    await engine.loadAttachments("m1");
    await engine.stageAttachment("m1", "t1", async () => ({ kind: "text", size: 5, text: new Blob(["hello"]) }));
    expect(await engine.attachmentBlobOf("m1", "t1")?.text()).toBe("hello");
    const other = makeEngine([]);
    await other.loadAttachments("m1");
    await other.stageAttachment("m1", "t1", async () => ({ kind: "too_large", size: 4_000_000 }));
    expect(itemOf(other, "t1")).toMatchObject({ state: "ready", previewTooLarge: true });
    expect(other.attachmentBlobOf("m1", "t1")).toBeUndefined();
  });

  it("a refusal lands as a fetch refusal would, and only a retry asks again", async () => {
    const engine = makeEngine([]);
    await engine.loadAttachments("m1");
    await engine.stageAttachment("m1", "a1", async () => {
      throw new MutationRejectedError("over the limit", { status: 413, code: "payload_too_large" });
    });
    expect(itemOf(engine, "a1")?.state).toBe("too_large");
    await engine.stageAttachment("m1", "t1", async () => {
      throw new MutationRejectedError("the message moved", { status: 404, code: "not_found", retryable: true });
    });
    expect(itemOf(engine, "t1")).toMatchObject({ state: "failed", code: "not_found" });
    let asked = 0;
    await engine.stageAttachment("m1", "t1", async () => { asked += 1; return { kind: "too_large", size: 4_000_000 }; });
    expect(asked).toBe(0);
    await engine.stageAttachment("m1", "t1", async () => { asked += 1; return { kind: "too_large", size: 4_000_000 }; }, { retry: true });
    expect(asked).toBe(1);
  });

  it("a staged URL carries no bytes: an embedded picture's fetch still fetches, and the staged file goes", async () => {
    const fetched: string[] = [];
    const released: string[] = [];
    const engine = makeEngine(fetched, [wire("a1", "image/png", "logo@x")]);
    await engine.loadAttachments("m1");
    await engine.stageAttachment("m1", "a1", async () => staged("u-inline", released));
    await engine.openAttachment("m1", "a1");
    expect(fetched).toEqual(["a1"]);
    expect(released).toEqual(["u-inline"]);
    expect(engine.attachmentBlobOf("m1", "a1")).toBeDefined();
  });
});

describe("a window whose shell fetches the files", () => {
  /** A shell that holds what it fetched: `lose` forgets it, as a table that overflowed would. */
  function shell() {
    const seen = { staged: [] as string[], read: [] as string[], released: [] as string[], lost: false };
    const stage = async (id: string, mimeType: string): Promise<StagedPreview> => {
      seen.staged.push(id);
      const held = {
        size: 4,
        release: () => { seen.released.push(id); },
        read: async () => {
          seen.read.push(id);
          if (seen.lost) throw new Error("not held any more");
          return new Blob([`bytes of ${id}`]);
        },
      };
      return mimeType === "image/png" ? { kind: "url", url: `attachment-preview://localhost/${id}`, ...held }
        : mimeType.startsWith("text/") ? { kind: "text", text: new Blob([`text of ${id}`]), ...held } : { kind: "file", ...held };
    };
    return { stage, seen };
  }
  const PARTS = [wire("photo", "image/png"), wire("pdf", "application/pdf"), wire("zip", "application/zip"), { ...wire("ics", "text/calendar"), sizeBytes: 10 }, { ...wire("logo", "image/png", "l@x"), sizeBytes: 10 }];

  it("fetches each file once for all that is done with it, whatever comes first, and this document fetches none", async () => {
    const fetched: string[] = [];
    const engine = makeEngine(fetched, PARTS);
    const { stage, seen } = shell();
    engine.stagePartsWith(stage);
    await engine.loadAttachments("m1");
    const saved: string[] = [];
    const save = (id: string) => engine.deliverAttachment("m1", id, () => { saved.push(id); });
    // Looked at, then saved; saved, then looked at; saved alone; read for the invitation; drawn in the text and saved.
    await engine.stageAttachment("m1", "photo", () => stage("photo", "image/png"), { view: true });
    engine.releasePreviews("m1");
    await save("photo");
    await save("photo");
    await save("pdf");
    await engine.openAttachment("m1", "pdf", { view: true });
    await save("zip");
    await engine.loadCalendarTexts("m1");
    await engine.loadInlineImages("m1", ["l@x"]);
    await save("logo");
    expect(seen.staged).toEqual(["photo", "pdf", "zip", "ics", "logo"]);
    expect(saved).toEqual(["photo", "photo", "pdf", "zip", "logo"]);
    expect(seen.read, "bytes crossed into the document that nothing there needs").toEqual(["pdf", "logo"]);
    expect(await engine.attachmentBlobOf("m1", "pdf")?.text()).toBe("bytes of pdf");
    expect([...engine.calendarTextsOf("m1").values()]).toEqual(["text of ics"]);
    expect(engine.inlineImagesOf("m1").size).toBe(1);
    expect(fetched).toEqual([]);
    expect(seen.released).toEqual([]);
    engine.releaseAttachments("m1");
    expect([...seen.released].sort()).toEqual(["ics", "logo", "pdf", "photo", "zip"]);
  });

  it("a look at a file already on its way for its tile or a save gets the bytes it needs, out of the one fetch", async () => {
    for (const first of ["ahead", "save"] as const) {
      const engine = makeEngine([], PARTS);
      const { stage, seen } = shell();
      let land: () => void = () => {};
      engine.stagePartsWith(async (id, type) => { await new Promise<void>((r) => { land = r; }); return stage(id, type); });
      await engine.loadAttachments("m1");
      if (first === "save") void engine.deliverAttachment("m1", "pdf", () => true);
      else void engine.stageAttachment("m1", "pdf", async (id, type) => { await new Promise<void>((r) => { land = r; }); return stage(id, type); });
      const look = engine.openAttachment("m1", "pdf", { view: true });
      await new Promise((r) => setTimeout(r, 0));
      land();
      await look;
      expect(await engine.attachmentBlobOf("m1", "pdf")?.text(), first).toBe("bytes of pdf");
      expect([seen.staged, seen.read]).toEqual([["pdf"], ["pdf"]]);
    }
  });

  it("a text the shell hands no words of is read out of its hold; one over its cap never is", async () => {
    const engine = makeEngine([], [wire("links", "text/uri-list"), wire("log", "text/plain")]);
    const reads: string[] = [];
    engine.stagePartsWith(async (id) => ({
      kind: id === "log" ? "too_large" : "file", read: async () => { reads.push(id); return new Blob([`words of ${id}`]); },
    }));
    await engine.loadAttachments("m1");
    for (const id of ["links", "log", "links", "log"]) await engine.openAttachment("m1", id, { view: true });
    expect(await engine.attachmentBlobOf("m1", "links")?.text()).toBe("words of links");
    expect(itemOf(engine, "log")).toMatchObject({ state: "ready", previewTooLarge: true });
    expect(reads).toEqual(["links"]);
  });

  it("a file the shell lost is fetched again by the next press", async () => {
    const engine = makeEngine([], PARTS);
    const { stage, seen } = shell();
    engine.stagePartsWith(stage);
    await engine.loadAttachments("m1");
    await engine.stageAttachment("m1", "pdf", () => stage("pdf", "application/pdf"));
    seen.lost = true;
    await engine.openAttachment("m1", "pdf");
    expect(itemOf(engine, "pdf")).toMatchObject({ state: "failed", retryable: true });
    seen.lost = false;
    await engine.openAttachment("m1", "pdf", { retry: true });
    expect(itemOf(engine, "pdf")?.state).toBe("ready");
    expect(seen.staged).toEqual(["pdf", "pdf"]);
    expect(seen.released).toEqual(["pdf"]);
  });

  it("a save whose file cannot be fetched saves nothing and the tile says why", async () => {
    const engine = makeEngine([], PARTS);
    engine.stagePartsWith(async () => { throw new MutationRejectedError("moved", { status: 404, code: "not_found", retryable: false }); });
    await engine.loadAttachments("m1");
    let saves = 0;
    expect(await engine.deliverAttachment("m1", "zip", () => { saves += 1; })).toBeUndefined();
    expect(saves).toBe(0);
    expect(itemOf(engine, "zip")).toMatchObject({ state: "failed", code: "not_found" });
  });
});

describe("the window owns the eviction", () => {
  it("past the cap the oldest staged preview is released and back to idle; a revisit stages it again", async () => {
    const { STAGED_PREVIEWS_KEPT } = await import("../src/engine.js");
    const n = STAGED_PREVIEWS_KEPT + 1;
    const parts = Array.from({ length: n }, (_, i) => wire(`p${i}`, "image/png"));
    const engine = makeEngine([], parts);
    await engine.loadAttachments("m1");
    const released: string[] = [];
    const asked: string[] = [];
    let serial = 0;
    const stage = (id: string) => () => { asked.push(id); return Promise.resolve(staged(`u${serial++}-${id}`, released)); };
    for (const p of parts) await engine.stageAttachment("m1", p.id, stage(p.id));
    expect(released, "the window kept more staged previews than its cap").toEqual(["u0-p0"]);
    expect(itemOf(engine, "p0")).toMatchObject({ state: "idle" });
    expect(itemOf(engine, "p0")?.objectUrl).toBeUndefined();
    expect(itemOf(engine, "p1")).toMatchObject({ state: "ready", objectUrl: "u1-p1" });
    await engine.stageAttachment("m1", "p0", stage("p0"));
    expect(asked.filter((id) => id === "p0")).toHaveLength(2);
    expect(itemOf(engine, "p0")).toMatchObject({ state: "ready", objectUrl: `u${n}-p0` });
    expect(released).toEqual(["u0-p0", "u1-p1"]);
    expect(itemOf(engine, "p1")?.state).toBe("idle");
  });
});
