import type { AttachmentWire } from "@ohmail/wire";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HttpAdapter } from "../src/adapters/http-adapter.js";
import type { EngineAdapter } from "../src/adapters/adapter.js";
import { OhmailEngine } from "../src/engine.js";
import { STAGED_PREVIEWS_KEPT } from "../src/engine/attachment-items.js";
import { MutationRejectedError } from "../src/types.js";

/**
 * ONE READ FOR ONE FILE, WHOEVER WANTS IT, AND IT IS OVER WITH ITS LETTER. The tile, the look, a save, the letter's
 * own pictures and the invitation join the read on its way. A read whose letter was let go is ended: what it still
 * brings touches no later read, mints no address and saves nothing. What was fetched is held under one bound for
 * all letters.
 */

let minted: string[];
let revoked: string[];
beforeEach(() => {
  minted = [];
  revoked = [];
  (globalThis as { URL: unknown }).URL = {
    createObjectURL: () => { const url = `blob:${minted.length + 1}`; minted.push(url); return url; },
    revokeObjectURL: (url: string) => { revoked.push(url); },
  };
});
afterEach(() => { delete (globalThis as { URL?: unknown }).URL; });

interface Ask { id: string; signal: AbortSignal | undefined; land: (blob: Blob) => void; fail: (err: unknown) => void }

function wire(id: string, over: Partial<AttachmentWire> = {}): AttachmentWire {
  return { id, filename: `${id}.png`, contentType: "image/png", sizeBytes: 3, inline: false, messageId: "m", ...over };
}

function engineOver(parts: AttachmentWire[]) {
  const asks: Ask[] = [];
  const adapter: EngineAdapter = {
    sync: async () => ({ changes: [], cursor: "1", hasMore: false }) as never,
    mutate: async () => ({ changes: [], seq: null }),
    withdrawSend: async () => ({ outcome: "unsupported" as const }),
    fetchBody: async () => null,
    listAttachments: async () => parts,
    fetchAttachment: (id, signal) => new Promise<Blob>((land, fail) => { asks.push({ id, signal, land, fail }); }),
  };
  return { engine: new OhmailEngine({ adapter, inlineImageUrls: "object" }), asks };
}

const itemOf = (engine: OhmailEngine, messageId: string, id: string) => {
  const held = engine.attachmentsOf(messageId, { includeInlineParts: true });
  return held.state === "ready" ? held.items.find((item) => item.id === id) : undefined;
};
const ticks = async (): Promise<void> => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); };
const png = (size = 3): Blob => ({ size, type: "image/png", slice: () => png(size) }) as unknown as Blob;
const real = (text: string): Blob => new Blob([text], { type: "image/png" });

describe("a read whose letter was let go", () => {
  for (const end of ["lands", "fails"] as const) {
    it(`${end} last and leaves the reopened letter's own read alone`, async () => {
      const { engine, asks } = engineOver([wire("a")]);
      await engine.loadAttachments("m");
      const first = engine.openAttachment("m", "a");
      let saves = 0;
      const save = engine.deliverAttachment("m", "a", () => { saves += 1; });
      await ticks();
      engine.releaseAttachments("m");
      expect(asks[0]!.signal?.aborted, "the read nobody waits for goes on").toBe(true);
      await engine.loadAttachments("m");
      const second = engine.openAttachment("m", "a");
      await ticks();
      expect(asks.map((ask) => ask.id), "the reopened letter waited on the read that was ended").toEqual(["a", "a"]);

      asks[1]!.land(real("new"));
      await second;
      if (end === "lands") asks[0]!.land(real("old"));
      else asks[0]!.fail(new Error("gone"));
      await first;
      await save;
      expect(await engine.attachmentBlobOf("m", "a")?.text()).toBe("new");
      expect(itemOf(engine, "m", "a")).toMatchObject({ state: "ready", objectUrl: "blob:1" });
      expect(minted, "the ended read minted an address").toEqual(["blob:1"]);
      expect(revoked).toEqual([]);
      expect(saves, "the ended read saved a file").toBe(0);
    });
  }

  it("does not end the read of the same part under another letter", async () => {
    const { engine, asks } = engineOver([wire("a")]);
    await engine.loadAttachments("m");
    await engine.loadAttachments("n");
    void engine.openAttachment("m", "a");
    void engine.openAttachment("n", "a");
    await ticks();
    engine.releaseAttachments("m");
    expect(asks.map((ask) => ask.signal?.aborted)).toEqual([true, false]);
  });
});

describe("whoever wants the file joins its read", () => {
  it("two looks, a save pressed twice and the letter's own picture are one request and one save", async () => {
    const { engine, asks } = engineOver([wire("a", { inline: true, contentId: "pic@x" })]);
    await engine.loadAttachments("m");
    const pictures = engine.loadInlineImages("m", ["pic@x"]);
    const looks = [engine.openAttachment("m", "a", { view: true }), engine.openAttachment("m", "a")];
    const saved: string[] = [];
    const save = async (item: { blob?: Blob }) => { saved.push(await item.blob!.text()); return true; };
    const saves = [
      engine.deliverAttachment("m", "a", save),
      engine.deliverAttachment("m", "a", save),
    ];
    await ticks();
    expect(asks).toHaveLength(1);
    asks[0]!.land(real("photo"));
    await Promise.all([pictures, ...looks]);
    expect(await Promise.all(saves)).toEqual([true, undefined]);
    expect(saved).toEqual(["photo"]);
    expect(asks).toHaveLength(1);
    expect([...engine.inlineImagesOf("m")]).toEqual([["pic@x", "blob:1"]]);
  });

  it("the invitation and a press on its file are one request", async () => {
    const { engine, asks } = engineOver([wire("i", { filename: "invite.ics", contentType: "text/calendar" })]);
    await engine.loadAttachments("m");
    const card = engine.loadCalendarTexts("m");
    await ticks();
    const press = engine.openAttachment("m", "i");
    asks[0]!.land(new Blob(["BEGIN:VCALENDAR"]));
    await Promise.all([card, press]);
    expect(asks).toHaveLength(1);
    expect([...engine.calendarTextsOf("m").values()]).toEqual(["BEGIN:VCALENDAR"]);
  });

  it("a redraw that asks again while it is told of the read joins it", async () => {
    const { engine, asks } = engineOver([wire("a")]);
    await engine.loadAttachments("m");
    let again: Promise<void> | undefined;
    const stop = engine.subscribe(() => { again ??= engine.openAttachment("m", "a"); });
    void engine.openAttachment("m", "a");
    stop();
    await ticks();
    expect(again).toBeDefined();
    expect(asks).toHaveLength(1);
  });
});

describe("what is held of all letters", () => {
  const MIB = 1024 * 1024;

  async function fetched(engine: OhmailEngine, asks: Ask[], messageId: string, id: string, size: number, view = false) {
    const read = engine.openAttachment(messageId, id, { view });
    await ticks();
    asks.at(-1)!.land(png(size));
    await read;
  }

  it("is bounded by memory over letters: the least lately used goes, and a press fetches it anew", async () => {
    const { engine, asks } = engineOver([wire("a"), wire("b")]);
    await engine.loadAttachments("m");
    await engine.loadAttachments("n");
    await fetched(engine, asks, "m", "a", 14 * MIB);
    await fetched(engine, asks, "m", "b", 14 * MIB);
    // Looked at again: b is now the one used longest ago.
    await engine.openAttachment("m", "a");
    await fetched(engine, asks, "n", "a", 14 * MIB);
    expect(itemOf(engine, "m", "b")).toMatchObject({ state: "idle" });
    expect(itemOf(engine, "m", "b")?.blob).toBeUndefined();
    expect(revoked).toEqual(["blob:2"]);
    expect(itemOf(engine, "m", "a")?.state).toBe("ready");
    expect(itemOf(engine, "n", "a")?.state).toBe("ready");
    await fetched(engine, asks, "m", "b", 1);
    expect(asks).toHaveLength(4);
    expect(itemOf(engine, "m", "b")?.state).toBe("ready");
  });

  it("is bounded by number", async () => {
    const parts = Array.from({ length: STAGED_PREVIEWS_KEPT + 1 }, (_, i) => wire(`p${i}`));
    const { engine, asks } = engineOver(parts);
    await engine.loadAttachments("m");
    for (const part of parts) await fetched(engine, asks, "m", part.id, 10);
    expect(parts.map((part) => itemOf(engine, "m", part.id)?.state)).toEqual(["idle", ...Array(STAGED_PREVIEWS_KEPT).fill("ready")]);
  });

  it("never lets go the file the look shows, nor one being saved, nor one that just came; one larger than the bound goes after its last use", async () => {
    const { engine, asks } = engineOver([wire("shown"), wire("saved"), wire("large")]);
    await engine.loadAttachments("m");
    await fetched(engine, asks, "m", "shown", 10 * MIB, true);
    await fetched(engine, asks, "m", "saved", 10 * MIB);
    let finish: () => void = () => {};
    const save = engine.deliverAttachment("m", "saved", () => new Promise<void>((done) => { finish = done; }));
    await ticks();
    await fetched(engine, asks, "m", "large", 40 * MIB);
    expect(["shown", "saved", "large"].map((id) => itemOf(engine, "m", id)?.state)).toEqual(["ready", "ready", "ready"]);
    finish();
    await save;
    // The end of a use makes room: the file that never fitted goes, and nobody pays for it.
    expect(["shown", "saved", "large"].map((id) => itemOf(engine, "m", id)?.state)).toEqual(["ready", "ready", "idle"]);
  });

  it("lets a file larger than the bound go when its save is over, and when the look at it closes", async () => {
    const { engine, asks } = engineOver([wire("large"), wire("small")]);
    await engine.loadAttachments("m");
    await fetched(engine, asks, "m", "small", MIB);
    const saved = engine.deliverAttachment("m", "large", (item) => item.blob?.size);
    await ticks();
    asks.at(-1)!.land(png(35 * MIB));
    expect(await saved).toBe(35 * MIB);
    expect(itemOf(engine, "m", "large")).toMatchObject({ state: "idle" });
    expect(itemOf(engine, "m", "large")?.blob, "a saved file stayed in memory with nobody using it").toBeUndefined();
    expect(itemOf(engine, "m", "small")?.state).toBe("ready");

    await fetched(engine, asks, "m", "large", 35 * MIB, true);
    await engine.deliverAttachment("m", "large", () => {});
    expect(itemOf(engine, "m", "large")?.state, "a save took the file from the look").toBe("ready");
    engine.releasePreviews("m");
    expect(itemOf(engine, "m", "large")?.state).toBe("idle");
    expect(itemOf(engine, "m", "small")?.state).toBe("ready");
  });

  it("a file of a set is the set's until its end, though it is not held for it; one that did not come is free at once", async () => {
    const { engine, asks } = engineOver([wire("a"), wire("b")]);
    await engine.loadAttachments("m");
    let end: () => void = () => {};
    const until = new Promise<void>((r) => { end = r; });
    const press = (id: string, opts: object = {}) => engine.deliverAttachment("m", id, () => "saved", { already: "already", ...opts });
    const first = press("a", { until });
    const second = press("b", { until, after: first });
    await ticks();
    asks[0]!.land(png(35 * MIB));
    expect(await first).toBe("saved");
    expect(await press("a")).toBe("already");
    expect(itemOf(engine, "m", "a")?.state, "a file past the bound was kept for the rest of the set").toBe("idle");
    await ticks();
    asks[1]!.fail(new MutationRejectedError("gone", { status: 404, code: "not_found", retryable: false }));
    expect(await second).toBeUndefined();
    const again = press("b", { retry: true });
    await ticks();
    asks[2]!.land(png());
    expect(await again, "a file that did not come was kept from a person's press").toBe("saved");
    end();
    await ticks();
    const later = press("a");
    await ticks();
    asks[3]!.land(png());
    expect(await later).toBe("saved");
  });

  it("files reserved for one set are saved in its order, and a press on one of them meanwhile is that save", async () => {
    const { engine, asks } = engineOver([wire("a"), wire("b")]);
    await engine.loadAttachments("m");
    await fetched(engine, asks, "m", "b", 3);
    const saved: string[] = [];
    const save = (item: { id: string }) => { saved.push(item.id); return "saved"; };
    const first = engine.deliverAttachment("m", "a", save);
    const second = engine.deliverAttachment("m", "b", save, { after: first });
    await ticks();
    expect(await engine.deliverAttachment("m", "b", save, { already: "already" })).toBe("already");
    expect(saved, "a file went before the one it waits for").toEqual([]);
    asks.at(-1)!.land(png());
    expect(await Promise.all([first, second])).toEqual(["saved", "saved"]);
    expect(saved).toEqual(["a", "b"]);
  });
});

describe("the request itself", () => {
  it("ends with its reader, in the middle of the body too, and is kept in no cache of the browser's", async () => {
    const seen: RequestInit[] = [];
    let cancelled = 0;
    const body = () => new ReadableStream<Uint8Array>({
      start: (stream) => stream.enqueue(new Uint8Array([1])),
      cancel: () => { cancelled += 1; },
    });
    const adapter = new HttpAdapter({
      baseUrl: "http://api.test",
      fetch: async (_url, init) => { seen.push(init!); return new Response(body(), { status: 200 }); },
    });
    const stop = new AbortController();
    const read = adapter.fetchAttachment("a", stop.signal).then(() => "whole", () => "ended");
    await new Promise((done) => setTimeout(done, 5));
    stop.abort();
    expect(await read).toBe("ended");
    expect(cancelled, "the transport kept reading for nobody").toBe(1);
    expect(seen[0]!.cache).toBe("no-store");
  });
});
