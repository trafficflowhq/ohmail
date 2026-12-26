import type { AttachmentWire } from "@ohmail/wire";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EngineAdapter } from "../src/adapters/adapter.js";
import {
  CALENDAR_TEXT_MAX_BYTES,
  CALENDAR_TEXT_MAX_PARTS,
  INLINE_IMAGE_MAX_BYTES,
  INLINE_IMAGE_MAX_PARTS,
  OhmailEngine,
  type StagedPreview,
} from "../src/engine.js";
import { MemoryMirrorStore } from "../src/store.js";
import { MutationRejectedError } from "../src/types.js";

/**
 * ONE RULE FOR WHAT IS FETCHED WITH NOBODY PRESSING: the pictures in a letter's text and its invitation, like its files
 * loaded ahead. Each request asks as it goes out whether the letter still lies where that may be and whether there is
 * room left, the first one, one made again, and one a recovery begins; and what was asked for a letter counts for as
 * long as it is open. A person's press asks neither.
 */

const LETTER = { folder: "INBOX", mailboxId: "box", sensitivity: { sensitive: false } };
const BODY = { state: "ready", text: "Text", html: null };
const picture = (n: number, over: Partial<AttachmentWire> = {}): AttachmentWire =>
  ({ id: `p${n}`, filename: `p${n}.png`, contentType: "image/png", sizeBytes: 9, inline: true, contentId: `c${n}@x`, messageId: "m", ...over });
const invite = (n: number, over: Partial<AttachmentWire> = {}): AttachmentWire =>
  ({ ...picture(n), id: `i${n}`, contentType: "text/calendar", inline: false, contentId: null, ...over });
const blob = (size: number, type = "image/png"): Blob => ({ size, type, slice: () => blob(size, type), text: async () => "BEGIN:VCALENDAR" }) as unknown as Blob;
const stalled = () => new MutationRejectedError("nothing came", { code: "timeout", retryable: true });

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 0, 5) });
  let n = 0;
  (globalThis as { URL: unknown }).URL = { createObjectURL: () => `blob:${++n}`, revokeObjectURL: () => {} };
});
afterEach(() => { delete (globalThis as { URL?: unknown }).URL; vi.useRealTimers(); });

/** `answer` says what the nth ask of a part gets; by default its bytes. */
async function rig(parts: AttachmentWire[], letter: object = LETTER, answer: (id: string, nth: number) => Blob | Error = () => blob(9)) {
  const asked: string[] = [];
  const store = new MemoryMirrorStore();
  const adapter: EngineAdapter = {
    sync: async () => ({ changes: [], cursor: "1", hasMore: false }) as never,
    mutate: async () => ({ changes: [], seq: null }),
    withdrawSend: async () => ({ outcome: "unsupported" as const }),
    fetchBody: async () => null,
    listAttachments: async () => parts,
    fetchAttachment: async (id) => {
      asked.push(id);
      const got = answer(id, asked.filter((one) => one === id).length);
      if (got instanceof Error) throw got;
      return got;
    },
  };
  const engine = new OhmailEngine({ adapter, store, inlineImageUrls: "object" });
  const put = async (more: object) => { await store.putLocal("message", "m", { id: "m", ...letter, ...more }); };
  await put({});
  await store.putLocal("message_body", "m", BODY);
  const settle = async () => { for (let i = 0; i < 3; i += 1) await vi.advanceTimersByTimeAsync(0); };
  const later = async () => { await vi.advanceTimersByTimeAsync(300_000); engine.reaskDueParts(); await settle(); };
  const open = async () => {
    await engine.loadAttachments("m");
    void engine.loadInlineImages("m", parts.flatMap((part) => part.contentId ?? []));
    void engine.loadCalendarTexts("m");
    await settle();
  };
  const item = (id: string) => {
    const held = engine.attachmentsOf("m", { includeInlineParts: true });
    return held.state === "ready" ? held.items.find((one) => one.id === id) : undefined;
  };
  return { engine, store, asked, put, later, open, item, settle };
}
type World = Awaited<ReturnType<typeof rig>>;

describe("whether the letter lies where that may be", () => {
  const firstFails = (_: string, nth: number) => (nth === 1 ? stalled() : blob(9));
  it.each([
    ["went to Spam", (w: World) => w.put({ folder: "Spam" })],
    ["went to the Screener", (w: World) => w.put({ folder: "ohmail/Screener" })],
    ["is on its way out of Spam", (w: World) => w.put({ physicalFolder: "ohmail/Quarantine" })],
    ["has its text kept back", (w: World) => w.store.putLocal("message_body", "m", { ...BODY, withheld: "junk_filed" })],
  ] as [string, (w: World) => Promise<void>][])("a letter that %s is asked for no picture and no invitation again, nor for one more", async (_, change) => {
    for (const parts of [Array.from({ length: 5 }, (_unused, n) => picture(n)), [invite(0), invite(1)]]) {
      const w = await rig(parts, LETTER, firstFails);
      const going = w.open();
      await change(w);
      await going;
      const before = w.asked.length;
      for (let i = 0; i < 5; i += 1) await w.later();
      expect(w.asked, "a request went out for a letter that lies apart").toHaveLength(before);
      for (const { id } of parts) expect(w.item(id)?.state, "a file nobody fetches goes on loading").not.toBe("loading");
      // A person's own press does.
      void w.engine.openAttachment("m", parts[0]!.id, { retry: true });
      await w.later();
      expect(w.item(parts[0]!.id)?.state).toBe("ready");
    }
  });

  it("control: a letter that stays is asked for all of it again", async () => {
    const w = await rig([picture(0), picture(1), invite(0)], LETTER, firstFails);
    await w.open();
    for (let i = 0; i < 3; i += 1) await w.later();
    expect(w.engine.inlineImagesOf("m").size).toBe(2);
    expect(w.engine.calendarTextsOf("m").size).toBe(1);
  });

  it("a letter in Spam from the start is asked for nothing, and draws once it is out again", async () => {
    const w = await rig([picture(0), invite(0)], { ...LETTER, folder: "Spam" });
    await w.open();
    expect(w.asked).toEqual([]);
    await w.put({ folder: "INBOX" });
    await w.engine.loadAttachments("other");
    await w.settle();
    expect(w.engine.inlineImagesOf("m").size).toBe(1);
    expect(w.engine.calendarTextsOf("m").size).toBe(1);
  });

  it("the Screener goes on showing the invitation of a letter that waits there", async () => {
    const w = await rig([invite(0)], { ...LETTER, folder: "ohmail/Screener" }, firstFails);
    await w.open();
    await w.later();
    expect(w.engine.calendarTextsOf("m").size).toBe(1);
  });
});

describe("whether there is room left", () => {
  it("a picture that comes after all brings no more pictures than one letter may have", async () => {
    const w = await rig(Array.from({ length: 24 }, (_, n) => picture(n)), LETTER, (id, nth) => (id === "p0" && nth === 1 ? stalled() : blob(9)));
    await w.open();
    for (let i = 0; i < 4; i += 1) await w.later();
    expect(new Set(w.asked).size).toBe(INLINE_IMAGE_MAX_PARTS);
    expect(w.engine.inlineImagesOf("m").size).toBe(INLINE_IMAGE_MAX_PARTS);
    // Nor does the letter's own page asking again, or a list asked for afresh.
    await w.open();
    await w.engine.reaskAttachments("m");
    await w.open();
    expect(new Set(w.asked).size).toBe(INLINE_IMAGE_MAX_PARTS);
  });

  it("an invitation that comes after all brings no more of them either", async () => {
    const w = await rig(Array.from({ length: 6 }, (_, n) => invite(n)), LETTER, (id, nth) => (id === "i0" && nth === 1 ? stalled() : blob(9)));
    await w.open();
    for (let i = 0; i < 4; i += 1) await w.later();
    expect(new Set(w.asked).size).toBe(CALENDAR_TEXT_MAX_PARTS);
    expect(w.engine.calendarTextsOf("m").size).toBe(CALENDAR_TEXT_MAX_PARTS);
  });

  it("the bytes that came count too: pictures larger than they say end it", async () => {
    const w = await rig(Array.from({ length: 12 }, (_, n) => picture(n)), LETTER, () => blob(INLINE_IMAGE_MAX_BYTES - 100));
    await w.open();
    expect(w.engine.inlineImagesOf("m").size).toBe(4);
    for (let i = 0; i < 3; i += 1) await w.later();
    expect(w.engine.inlineImagesOf("m").size).toBe(4);
  });

  it.each([
    ["picture", picture(0), INLINE_IMAGE_MAX_BYTES + 1], ["picture", picture(0), 35 * 1024 * 1024], ["invitation", invite(0), CALENDAR_TEXT_MAX_BYTES + 1],
  ])("one %s past its bound is let go at once, and a person who asks gets it", async (_, part, size) => {
    const w = await rig([part], LETTER, () => blob(size, part.contentType));
    await w.open();
    expect(w.item(part.id), "it was kept").toMatchObject({ state: "idle" });
    expect(w.item(part.id)?.blob).toBeUndefined();
    for (let i = 0; i < 3; i += 1) { await w.open(); await w.later(); }
    expect(w.asked, "it was asked for again by itself").toHaveLength(1);
    await w.engine.openAttachment("m", part.id, { view: true });
    expect(w.item(part.id)?.state).toBe("ready");
  });
});

describe("where the shell fetches the files", () => {
  async function shelled(size: number) {
    const w = await rig([picture(0), picture(1)]);
    const seen = { staged: [] as string[], read: [] as string[], released: [] as string[] };
    w.engine.stagePartsWith(async (id): Promise<StagedPreview> => {
      seen.staged.push(id);
      return {
        kind: "url", url: `held:${id}`, size, release: () => { seen.released.push(id); },
        read: async () => { seen.read.push(id); return blob(size); },
      };
    });
    return { ...w, seen };
  }

  it("a picture past its bound is let go by the shell, and its bytes do not come here", async () => {
    const w = await shelled(10 * 1024 * 1024);
    await w.open();
    expect(w.seen).toEqual({ staged: ["p0", "p1"], read: [], released: ["p0", "p1"] });
    expect(w.item("p0")).toMatchObject({ state: "idle" });
    // Looked at by a person it stays, and the text still does not take it in by itself.
    await w.engine.stageAttachment("m", "p0", async () => ({ kind: "url", url: "held:look", size: 10 * 1024 * 1024, read: async () => { w.seen.read.push("p0"); return blob(1); } }), { view: true });
    await w.open();
    expect(w.item("p0")).toMatchObject({ state: "ready", objectUrl: "held:look" });
    expect(w.seen.read).toEqual([]);
  });

  it("a letter that lies apart is fetched nothing of, there either", async () => {
    const w = await shelled(9);
    await w.put({ folder: "Junk" });
    await w.open();
    expect(w.seen.staged).toEqual([]);
    await w.put({ folder: "INBOX" });
    await w.engine.loadAttachments("other");
    await w.settle();
    expect(w.seen.read).toEqual(["p0", "p1"]);
    expect(w.engine.inlineImagesOf("m").size).toBe(2);
  });
});
