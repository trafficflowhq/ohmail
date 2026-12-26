import type { AttachmentWire } from "@ohmail/wire";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EngineAdapter } from "../src/adapters/adapter.js";
import { HttpAdapter } from "../src/adapters/http-adapter.js";
import { OhmailEngine, PART_REASK_DELAYS_MS } from "../src/engine.js";
import { MutationRejectedError } from "../src/types.js";
import { REASK_MAX } from "../src/wire-reask.js";

/**
 * A FILE OR A LIST THAT DID NOT COME IS ASKED FOR AGAIN BY ITSELF, one budget for each, whoever wanted it. Whoever
 * pressed still waits through it: the save or the look comes once, when the file does. A refusal somebody answered is
 * not asked again, a device without a line spends nothing, and a press on what waits asks at once.
 */

const START = Date.UTC(2026, 0, 5, 9);
const stalled = () => new MutationRejectedError("nothing came", { code: "timeout", retryable: true });
const offline = () => new MutationRejectedError("no line", { code: "network", retryable: true });
const gone = () => new MutationRejectedError("gone", { status: 404, code: "not_found", retryable: false });

beforeEach(() => { vi.useFakeTimers({ now: START, toFake: ["setTimeout", "clearTimeout", "Date"] }); });
afterEach(() => { vi.useRealTimers(); });

const wire = (id: string, over: Partial<AttachmentWire> = {}): AttachmentWire =>
  ({ id, filename: `${id}.pdf`, contentType: "application/pdf", sizeBytes: 3, inline: false, messageId: "m", ...over });

function rig(say: { list?: () => Error | null; part?: (id: string) => Error | null; line?: () => boolean } = {}, parts = [wire("a"), wire("b")]) {
  const asks = { list: 0, part: [] as string[], at: [] as number[] };
  const adapter: EngineAdapter = {
    sync: async () => {
      if (say.line?.() === false) throw offline();
      return { changes: { creates: [], updates: [], moves: [], deletes: [] }, cursor: "1", hasMore: false, serverTime: new Date().toISOString() } as never;
    },
    mutate: async () => ({ changes: [], seq: null }),
    withdrawSend: async () => ({ outcome: "unsupported" as const }),
    fetchBody: async () => null,
    listAttachments: async () => { asks.list += 1; const no = say.list?.(); if (no) throw no; return parts; },
    fetchAttachment: async (id) => {
      asks.part.push(id);
      asks.at.push(Date.now() - START);
      const no = say.part?.(id);
      if (no) throw no;
      return new Blob([`bytes of ${id}`]);
    },
  };
  const engine = new OhmailEngine({ adapter });
  const item = (id = "a") => {
    const held = engine.attachmentsOf("m", { includeInlineParts: true });
    return held.state === "ready" ? held.items.find((one) => one.id === id) : undefined;
  };
  return { engine, asks, item };
}
const settle = () => vi.advanceTimersByTimeAsync(0);
/** The surface's cadence: a sync, then what is due. */
async function sync(engine: OhmailEngine): Promise<void> {
  try { await engine.syncOnce(); engine.reaskDueParts(); } catch { /* no line: nothing is asked */ }
  await settle();
}

describe("a file that stalled", () => {
  it("is asked again on the next answered sync, and every press on it ends in one save", async () => {
    let down = true;
    const { engine, asks, item } = rig({ part: () => (down ? stalled() : null) });
    await engine.loadAttachments("m");
    let looked = false;
    void engine.openAttachment("m", "a", { view: true }).then(() => { looked = true; });
    const saved: string[] = [];
    const save = engine.deliverAttachment("m", "a", async (it) => { saved.push(await it.blob!.text()); return true; });
    await settle();
    expect(item()).toMatchObject({ state: "failed", code: "timeout", reasking: true });
    expect(looked, "the look was told it is over while the file is still asked for").toBe(false);
    expect(await engine.deliverAttachment("m", "a", () => { saved.push("twice"); })).toBeUndefined();

    down = false;
    // The re-ask is due in the very moment the server answers the sync: one ask, not two.
    vi.setSystemTime(START + PART_REASK_DELAYS_MS[0]!);
    await sync(engine);
    expect(asks.part).toEqual(["a", "a"]);
    expect(await save).toBe(true);
    expect(saved).toEqual(["bytes of a"]);
    expect(looked).toBe(true);
    expect(item()).toMatchObject({ state: "ready" });
    expect(item()?.reasking).toBeUndefined();
    expect(item()?.code).toBeUndefined();
  });

  it("waits out its steps on the clock while syncs are answered, then says so, and a person's retry starts over", async () => {
    const { engine, asks, item } = rig({ part: stalled });
    await engine.loadAttachments("m");
    let over = false;
    void engine.openAttachment("m", "a").then(() => { over = true; });
    await settle();
    for (let t = 0; t < 700; t += 5) { await vi.advanceTimersByTimeAsync(5_000); await sync(engine); }
    // The first answered sync takes the first step early; the others wait their time.
    expect(asks.at).toEqual([0, 5_000, 65_000, 305_000]);
    expect(asks.at).toHaveLength(1 + REASK_MAX);
    expect(over).toBe(true);
    expect(item()).toMatchObject({ state: "failed", code: "timeout", retryable: true });
    expect(item()?.reasking).toBeUndefined();

    void engine.openAttachment("m", "a", { retry: true });
    await settle();
    expect(item()).toMatchObject({ state: "failed", reasking: true });
    expect(asks.part).toHaveLength(2 + REASK_MAX);
  });

  it("spends nothing while the device has no line, and goes first when the line is back", async () => {
    let line = true;
    const { engine, asks, item } = rig({ part: () => (line ? null : offline()), line: () => line });
    await engine.loadAttachments("m");
    line = false;
    void engine.openAttachment("m", "a");
    await settle();
    for (let i = 0; i < 100; i += 1) { await vi.advanceTimersByTimeAsync(60_000); await sync(engine); }
    expect(asks.part).toHaveLength(1);
    expect(item()).toMatchObject({ reasking: true });
    line = true;
    await sync(engine);
    expect(item()?.state).toBe("ready");
    expect(asks.part).toHaveLength(2);
  });

  it("keeps each file's own time, and holds no place in the line meanwhile", async () => {
    const down = new Set(["a", "b"]);
    const { engine, asks } = rig({ part: (id) => (down.has(id) ? new MutationRejectedError("no answer", { status: 424, code: "mail_server_unreachable", retryable: true }) : null) },
      [wire("a"), wire("b"), wire("c")]);
    await engine.loadAttachments("m");
    void engine.openAttachment("m", "a");
    await vi.advanceTimersByTimeAsync(10_000);
    void engine.openAttachment("m", "b");
    await settle();
    await engine.openAttachment("m", "c");
    expect(asks.part).toEqual(["a", "b", "c"]);
    await vi.advanceTimersByTimeAsync(5_000);
    await sync(engine);
    expect(asks.part.slice(3)).toEqual(["a"]);
    await vi.advanceTimersByTimeAsync(10_000);
    await sync(engine);
    expect(asks.part.slice(3)).toEqual(["a", "b"]);
  });

  it("a press on a picture that waits asks at once", async () => {
    let down = true;
    const { engine, asks } = rig({ part: () => (down ? stalled() : null) }, [wire("a", { contentType: "image/png", inline: true, contentId: "p@x" })]);
    await engine.loadInlineImages("m", ["p@x"]);
    expect(asks.part).toHaveLength(1);
    down = false;
    await engine.openAttachment("m", "a");
    expect(asks.part).toHaveLength(2);
    await settle();
    expect(engine.inlineImagesOf("m").has("p@x")).toBe(true);
  });

  it("is not asked again after its letter was left, nor after a refusal, nor is a save the device refused", async () => {
    const left = rig({ part: stalled });
    await left.engine.loadAttachments("m");
    void left.engine.openAttachment("m", "a");
    await settle();
    left.engine.releaseAttachments("m");
    expect(left.engine.reaskDueAt()).toBeNull();
    const refused = rig({ part: gone });
    await refused.engine.loadAttachments("m");
    await refused.engine.openAttachment("m", "a");
    expect(refused.item()?.reasking).toBeUndefined();
    // What is done with the file is never done again by itself: only the fetch is.
    const refusedSave = rig();
    await refusedSave.engine.loadAttachments("m");
    let saves = 0;
    const said = await refusedSave.engine.deliverAttachment("m", "a", async (): Promise<string> => { saves += 1; throw stalled(); }, { refused: () => "not saved" });
    expect(said).toBe("not saved");
    expect(refusedSave.item()).toMatchObject({ state: "ready" });
    for (const { engine } of [left, refused, refusedSave]) {
      await vi.advanceTimersByTimeAsync(PART_REASK_DELAYS_MS[0]!);
      await sync(engine);
    }
    expect(left.asks.part).toHaveLength(1);
    expect(refused.asks.part).toHaveLength(1);
    expect(saves).toBe(1);
  });

  it("a limit that names its wait is not asked sooner; one that names none is left to the person", async () => {
    const limited = (retryAfterMs: number | null) => () => new MutationRejectedError("slow down", { status: 429, code: "rate_limited", retryable: true, retryAfterMs });
    const named = rig({ part: limited(50_000) });
    await named.engine.loadAttachments("m");
    void named.engine.openAttachment("m", "a");
    await settle();
    expect(named.engine.reaskDueAt()).toBe(START + 50_000);
    const bare = rig({ part: limited(null) });
    await bare.engine.loadAttachments("m");
    await bare.engine.openAttachment("m", "a");
    expect(bare.engine.reaskDueAt()).toBeNull();
  });

  it("a press keeps the wait the server named: on a file that waits, on one that gave up, and on the list", async () => {
    let limited = true;
    const slow = () => (limited ? new MutationRejectedError("slow down", { status: 429, code: "rate_limited", retryable: true, retryAfterMs: 90_000 }) : null);
    const picture = [wire("a", { contentType: "image/png", inline: true, contentId: "p@x" })];
    const waiting = rig({ part: slow }, picture);
    await waiting.engine.loadInlineImages("m", ["p@x"]);
    const save = waiting.engine.deliverAttachment("m", "a", () => "saved");
    await settle();
    expect(waiting.asks.part, "the press asked before the server's time").toHaveLength(1);
    expect(waiting.engine.reaskDueAt()).toBe(START + 90_000);

    const list = rig({ list: slow });
    await list.engine.loadAttachments("m");
    expect(await list.engine.loadAttachments("m", { retry: true })).toMatchObject({ state: "loading", retrying: true });
    expect(list.asks.list).toBe(1);

    limited = false;
    await vi.advanceTimersByTimeAsync(89_999);
    for (const { engine } of [waiting, list]) await sync(engine);
    expect([waiting.asks.part.length, list.asks.list]).toEqual([1, 1]);
    await vi.advanceTimersByTimeAsync(1);
    for (const { engine } of [waiting, list]) await sync(engine);
    expect([waiting.asks.part.length, list.asks.list]).toEqual([2, 2]);
    expect(await save).toBe("saved");

    limited = true;
    const spent = rig({ part: slow });
    await spent.engine.loadAttachments("m");
    void spent.engine.openAttachment("m", "a");
    for (let i = 0; i < REASK_MAX; i += 1) { await vi.advanceTimersByTimeAsync(300_000); await sync(spent.engine); }
    expect(spent.item()).toMatchObject({ state: "failed" });
    expect(spent.item()?.reasking).toBeUndefined();
    void spent.engine.openAttachment("m", "a", { retry: true });
    await settle();
    expect(spent.item(), "a press that has to wait does not say so").toMatchObject({ state: "failed", reasking: true });
    expect(spent.asks.part).toHaveLength(1 + REASK_MAX);
    limited = false;
    await vi.advanceTimersByTimeAsync(90_000);
    await sync(spent.engine);
    expect(spent.item()?.state).toBe("ready");
  });

  it("a busy mailbox is asked again when the server said, not sooner, pressed or not", async () => {
    let busy = true;
    const said = () => (busy ? new MutationRejectedError("busy", { status: 429, code: "mailbox_busy", retryable: true, retryAfterMs: 90_000 }) : null);
    const picture = [wire("a", { contentType: "image/png", inline: true, contentId: "p@x" })];
    const { engine, asks } = rig({ part: said }, picture);
    void engine.loadInlineImages("m", ["p@x"]);
    await settle();
    const save = engine.deliverAttachment("m", "a", () => "saved");
    for (let i = 0; i < 8; i += 1) { await vi.advanceTimersByTimeAsync(11_000); await sync(engine); }
    expect(asks.part, "the mailbox was asked before the server's time").toHaveLength(1);
    busy = false;
    await vi.advanceTimersByTimeAsync(2_000);
    await sync(engine);
    expect(await save).toBe("saved");
    expect(asks.part).toHaveLength(2);
  });

  it("a wait the server names within the mailbox's patience is waited in its line, whole", async () => {
    let busy = true;
    const said = () => (busy ? new MutationRejectedError("busy", { status: 429, code: "mailbox_busy", retryable: true, retryAfterMs: 25_000 }) : null);
    const { engine, asks, item } = rig({ part: said });
    await engine.loadAttachments("m");
    void engine.openAttachment("m", "a");
    await vi.advanceTimersByTimeAsync(24_999);
    expect(asks.part).toHaveLength(1);
    busy = false;
    await vi.advanceTimersByTimeAsync(5_002);
    expect(item()?.state).toBe("ready");
  });

  it("a letter opened again has all its asks before it, whatever a file of it spent the last time", async () => {
    const { engine, asks } = rig({ part: stalled });
    for (const visit of [1, 2]) {
      await engine.loadAttachments("m");
      void engine.openAttachment("m", "a");
      for (let i = 0; i < REASK_MAX + 1; i += 1) { await vi.advanceTimersByTimeAsync(300_000); await sync(engine); }
      expect(asks.part).toHaveLength(visit * (1 + REASK_MAX));
      engine.releaseAttachments("m");
    }
  });

  it("a stream that breaks after its first bytes is the wire's failure, and so is a list cut off", async () => {
    let broken = true;
    const adapter = new HttpAdapter({ baseUrl: "http://api.test", fetch: async (url) => {
      const list = url.endsWith("/attachments");
      const text = list ? JSON.stringify({ items: [wire("a")] }) : "%PDF";
      if (!broken) return new Response(text, { status: 200, headers: { "content-type": "application/json" } });
      return new Response(new ReadableStream<Uint8Array>({
        start: (stream) => { stream.enqueue(new TextEncoder().encode(text.slice(0, 2))); },
        pull: (stream) => { stream.error(new TypeError("terminated")); },
      }), { status: 200 });
    } });
    const engine = new OhmailEngine({ adapter });
    const late = async () => { for (let i = 0; i < 20; i += 1) await new Promise((r) => setImmediate(r)); };
    void engine.loadAttachments("m");
    await late();
    expect(engine.attachmentsOf("m")).toMatchObject({ state: "loading", retrying: true, code: "network" });
    broken = false;
    await vi.advanceTimersByTimeAsync(PART_REASK_DELAYS_MS[0]!);
    engine.reaskDueParts();
    await late();
    broken = true;
    void engine.openAttachment("m", "a");
    await late();
    const held = engine.attachmentsOf("m");
    expect(held.state === "ready" && held.items[0]).toMatchObject({ state: "failed", code: "network", reasking: true });
    expect(engine.reaskDueAt()).toBe(Date.now() + PART_REASK_DELAYS_MS[0]!);
  });

  it("tells the surface when something new waits, so a slow cadence can come sooner", async () => {
    const { engine } = rig({ part: stalled });
    await engine.loadAttachments("m");
    const armed = vi.fn();
    engine.onReaskArmed(armed);
    void engine.openAttachment("m", "a");
    await settle();
    expect(armed).toHaveBeenCalledTimes(1);
    expect(engine.reaskDueAt()).toBe(START + PART_REASK_DELAYS_MS[0]!);
  });
});

describe("a list that did not come", () => {
  it("reads as asked again, never as failed, and its files, pictures and invitation come with it", async () => {
    let down = true;
    const { engine, asks } = rig({ list: () => (down ? stalled() : null) }, [
      wire("p", { contentType: "image/png", inline: true, contentId: "p@x" }), wire("i", { filename: "invite.ics", contentType: "text/calendar" }),
    ]);
    const states: string[] = [];
    engine.subscribe(() => states.push(engine.attachmentsOf("m").state));
    await engine.loadInlineImages("m", ["p@x"]);
    await engine.loadCalendarTexts("m");
    expect(engine.attachmentsOf("m")).toEqual({ state: "loading", retrying: true, code: "timeout" });
    expect(asks.list, "a second surface asked for a list that waits").toBe(1);
    down = false;
    await sync(engine);
    expect(states).not.toContain("failed");
    expect(asks.list).toBe(2);
    expect(engine.inlineImagesOf("m").has("p@x")).toBe(true);
    expect([...engine.calendarTextsOf("m").keys()]).toEqual(["i"]);
  });

  it(`is asked ${REASK_MAX} times more, then says it failed, and an answer gives the next failure its whole budget`, async () => {
    const { engine, asks } = rig({ list: offline });
    await engine.loadAttachments("m");
    for (let t = 0; t < 700; t += 5) { await vi.advanceTimersByTimeAsync(5_000); await sync(engine); }
    expect(asks.list).toBe(1 + REASK_MAX);
    expect(engine.attachmentsOf("m")).toMatchObject({ state: "failed", code: "network", retryable: true });
    await engine.loadAttachments("m", { retry: true });
    expect(engine.attachmentsOf("m")).toMatchObject({ state: "loading", retrying: true });
  });
});
