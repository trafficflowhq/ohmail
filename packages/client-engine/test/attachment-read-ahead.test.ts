import type { AttachmentWire } from "@ohmail/wire";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HttpAdapter } from "../src/adapters/http-adapter.js";
import type { EngineAdapter } from "../src/adapters/adapter.js";
import { OhmailEngine, PART_REASK_DELAYS_MS, type StagedPreview } from "../src/engine.js";
import { AHEAD_MAX_BYTES, AHEAD_MAX_PARTS } from "../src/engine/attachment-items.js";
import { MemoryMirrorStore } from "../src/store.js";
import { MutationRejectedError } from "../src/types.js";

/**
 * THE FILES OF THE LETTER BEING READ COME BEFORE ANYBODY ASKS, within bounds: photos first, one at a time, behind
 * everything a person waits for, 5 MB and four files for one letter, and silently: a tile says nothing of it. Never
 * for a letter at the gate, in Spam, sensitive or unknown to the store. Leaving stops what has not begun and what
 * nobody asked for.
 */

const MB = 1_000_000;
const PRESSED = { state: "loading" };

interface Ask { id: string; signal: AbortSignal; arrived: (came: number, stated?: number) => boolean; land: (blob: Blob) => void; fail: (err: unknown) => void }

function wire(id: string, contentType: string, sizeBytes: number, over: Partial<AttachmentWire> = {}): AttachmentWire {
  return { id, filename: id, contentType, sizeBytes, inline: false, messageId: "m", ...over };
}
const photo = (id: string, size = MB) => wire(id, "image/jpeg", size);
const bytes = (size: number): Blob => ({ size, type: "image/jpeg", slice: () => bytes(size) }) as unknown as Blob;

const LETTER = { folder: "INBOX", mailboxId: "box", sensitivity: { sensitive: false } };

const BODY = { state: "ready", text: "Text", html: null };

async function rig(parts: AttachmentWire[], letter: object | null = LETTER, body: object | null = BODY) {
  const asks: Ask[] = [];
  const row = (id: string, seq: number) => ({ type: "message", op: "create", id, seq, updatedAt: new Date(0).toISOString(), entity: { id, ...letter } });
  const adapter: EngineAdapter = {
    sync: async () => ({
      changes: { creates: letter === null ? [] : [row("m", 1), row("n", 2)], updates: [], moves: [], deletes: [] },
      cursor: "2", hasMore: false, serverTime: new Date(0).toISOString(),
    }) as never,
    mutate: async () => ({ changes: [], seq: null }),
    withdrawSend: async () => ({ outcome: "unsupported" as const }),
    fetchBody: async () => null,
    listAttachments: async () => parts,
    fetchAttachment: (id, signal, arrived) =>
      new Promise<Blob>((land, fail) => { asks.push({ id, signal: signal!, arrived: arrived!, land, fail }); }),
  };
  const store = new MemoryMirrorStore();
  const engine = new OhmailEngine({ adapter, store, inlineImageUrls: "object" });
  await engine.syncOnce();
  if (body !== null) for (const id of ["m", "n"]) await store.putLocal("message_body", id, body);
  const item = (id: string, messageId = "m") => {
    const held = engine.attachmentsOf(messageId, { includeInlineParts: true });
    return held.state === "ready" ? held.items.find((one) => one.id === id) : undefined;
  };
  const world = { may: true };
  const read = (messageId: string) => engine.readAhead({
    messageId, may: () => world.may, read: (file) => engine.openAttachment(messageId, file.id, { ahead: true }),
  });
  return { engine, store, asks, item, world, read, asked: () => asks.map((ask) => ask.id) };
}
const ticks = async (): Promise<void> => { for (let i = 0; i < 30; i += 1) await Promise.resolve(); };

beforeEach(() => {
  let n = 0;
  (globalThis as { URL: unknown }).URL = { createObjectURL: () => `blob:${++n}`, revokeObjectURL: () => {} };
});
afterEach(() => { delete (globalThis as { URL?: unknown }).URL; vi.useRealTimers(); });

describe("what is read ahead", () => {
  it("photos first, then the rest in the letter's order, one at a time and silently", async () => {
    const { engine, asks, item, read, asked } = await rig([
      wire("plan.pdf", "application/pdf", MB), photo("one"), photo("two"), wire("a.zip", "application/zip", MB),
      wire("logo", "image/png", 10, { inline: true, contentId: "l@x" }), wire("invite.ics", "text/calendar", 10),
    ]);
    const said: (string | undefined)[] = [];
    engine.subscribe(() => said.push(item("one")?.state));
    read("m");
    await ticks();
    expect(asked(), "it read before the list was here").toEqual([]);
    await engine.loadAttachments("m");
    await ticks();
    for (const [at, id] of ["one", "two", "plan.pdf", "a.zip"].entries()) {
      expect(asked(), "more than one file at a time, or another order").toEqual(["one", "two", "plan.pdf", "a.zip"].slice(0, at + 1));
      expect(item(id)).toMatchObject({ state: "idle" });
      asks[at]!.land(bytes(MB));
      await ticks();
      expect(item(id)?.state).toBe("ready");
    }
    expect(said).not.toContain("loading");
    expect(asks).toHaveLength(4);
  });

  it("two photos loaded ahead, looked at and saved are one request each", async () => {
    const { engine, asks, read } = await rig([photo("one", 2_400_000), photo("two", 2_100_000), photo("three", 2_800_000)]);
    await engine.loadAttachments("m");
    read("m");
    for (const at of [0, 1]) { await ticks(); asks[at]!.land(bytes(2_400_000)); }
    await ticks();
    const saved: string[] = [];
    for (const id of ["one", "two"]) {
      await engine.openAttachment("m", id, { view: true });
      await engine.deliverAttachment("m", id, (file) => { saved.push(file.id); });
    }
    expect(saved).toEqual(["one", "two"]);
    expect(asks, "a file was asked for twice, or the third went past the letter's 5 MB").toHaveLength(2);
  });

  it("no more than four files and 5 MB for a letter, and no second start for a second look at it", async () => {
    const many = await rig(Array.from({ length: 9 }, (_, i) => photo(`p${i}`, 10)));
    await many.engine.loadAttachments("m");
    many.read("m");
    for (let i = 0; i < 9; i += 1) { await ticks(); many.asks[i]?.land(bytes(10)); }
    expect(many.asks).toHaveLength(AHEAD_MAX_PARTS);
    many.engine.readAhead(null);
    many.read("m");
    await ticks();
    expect(many.asks).toHaveLength(AHEAD_MAX_PARTS);

    // A file that does not fit does not stand in the way of a later small one; a size nobody knows is not tried.
    const sizes = await rig([photo("large", AHEAD_MAX_BYTES + 1), photo("unknown", 0), photo("most", 4 * MB), photo("over", 2 * MB), photo("small", MB)]);
    await sizes.engine.loadAttachments("m");
    sizes.read("m");
    for (let i = 0; i < 5; i += 1) { await ticks(); sizes.asks[i]?.land(bytes([4 * MB, MB][i]!)); }
    expect(sizes.asked()).toEqual(["most", "small"]);
  });

  it("a file larger than it says is stopped at the letter's rest, and a person who asks gets all of it", async () => {
    const { engine, asks, item, read } = await rig([photo("one", 10), photo("two", 10)]);
    await engine.loadAttachments("m");
    read("m");
    await ticks();
    expect(asks[0]!.arrived(AHEAD_MAX_BYTES)).toBe(true);
    expect(asks[0]!.arrived(0, AHEAD_MAX_BYTES + 1), "a size the answer states is not read first").toBe(false);
    void engine.openAttachment("m", "one");
    expect(asks[0]!.arrived(30 * MB), "a person's own read was cut").toBe(true);
    asks[0]!.land(bytes(AHEAD_MAX_BYTES));
    await ticks();
    expect(item("one")?.state).toBe("ready");
    expect(asks, "the second file was read past what the first really took").toHaveLength(1);
  });

  it.each([
    ["at the gate", { ...LETTER, folder: "ohmail/Screener" }], ["on its way out of the gate", { ...LETTER, physicalFolder: "ohmail/Screener" }],
    ["in Spam", { ...LETTER, folder: "ohmail/Quarantine" }], ["sensitive", { ...LETTER, sensitivity: { sensitive: true } }],
    ["protected", { ...LETTER, protected: { kind: "x" } }], ["not in the store", null],
    ["in the provider's Spam", { ...LETTER, folder: "Spam" }], ["in its Junk", { ...LETTER, folder: "INBOX/Junk E-mail" }],
    ["kept back", LETTER, { ...BODY, withheld: "junk_filed" }], ["without its text yet", LETTER, null],
  ] as [string, object | null, (object | null)?][])("nothing of a letter that is %s, and a press still opens its file", async (_, letter, body) => {
    const { engine, asks, item, read, asked } = await rig([photo("one")], letter, body === undefined ? BODY : body);
    await engine.loadAttachments("m");
    read("m");
    await ticks();
    expect(asks).toEqual([]);
    const press = engine.openAttachment("m", "one");
    await ticks();
    expect(asked()).toEqual(["one"]);
    asks[0]!.land(bytes(MB));
    await press;
    expect(item("one")?.state).toBe("ready");
  });
});

describe("every request asks whether it may go, as it goes", () => {
  const stalled = () => new MutationRejectedError("nothing came", { code: "timeout", retryable: true });
  type World = Awaited<ReturnType<typeof rig>>;
  const moved = (letter: object) => (w: World) => w.store.putLocal("message", "m", { id: "m", ...LETTER, ...letter });
  it.each([
    ["the letter went to the Screener", moved({ folder: "ohmail/Screener" })],
    ["the letter is on its way out of Spam", moved({ physicalFolder: "ohmail/Quarantine" })],
    ["the letter went to the provider's Junk", moved({ folder: "Junk" })],
    ["the letter is marked as sensitive", moved({ sensitivity: { sensitive: true } })],
    ["its text is kept back now", (w: World) => w.store.putLocal("message_body", "m", { ...BODY, withheld: "expunged" })],
    ["the account is no longer confirmed", async (w: World) => { w.world.may = false; }],
    ["another letter is read now", async (w: World) => w.engine.readAhead(null)],
  ] as [string, (w: World) => Promise<void> | void][])("no second request once %s", async (_, change) => {
    vi.useFakeTimers({ now: Date.UTC(2026, 0, 5) });
    for (const code of ["timeout", "mailbox_busy"]) {
      const w = await rig([photo("one")]);
      await w.engine.loadAttachments("m");
      w.read("m");
      await vi.advanceTimersByTimeAsync(0);
      w.asks[0]!.fail(code === "timeout" ? stalled() : new MutationRejectedError("busy", { status: 429, code, retryable: true, retryAfterMs: 1_000 }));
      await vi.advanceTimersByTimeAsync(0);
      await change(w);
      // Its own wait in the mailbox's line, and every step of the asks after it.
      for (let i = 0; i < 6; i += 1) { await vi.advanceTimersByTimeAsync(PART_REASK_DELAYS_MS.at(-1)!); w.engine.reaskDueParts(); }
      await vi.advanceTimersByTimeAsync(0);
      expect(w.asks, `${code}: a second request went out`).toHaveLength(1);
      expect(w.item("one")).toMatchObject({ state: "idle" });
    }
  });

  it("control: a letter that stays where it is gets its second request", async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 0, 5) });
    const w = await rig([photo("one")]);
    await w.engine.loadAttachments("m");
    w.read("m");
    await vi.advanceTimersByTimeAsync(0);
    w.asks[0]!.fail(stalled());
    await vi.advanceTimersByTimeAsync(PART_REASK_DELAYS_MS[0]!);
    w.engine.reaskDueParts();
    await vi.advanceTimersByTimeAsync(0);
    expect(w.asks).toHaveLength(2);
  });

  it("begins once the letter's text is here", async () => {
    const { engine, store, read, asked } = await rig([photo("one")], LETTER, null);
    await engine.loadAttachments("m");
    read("m");
    await ticks();
    expect(asked()).toEqual([]);
    await store.putLocal("message_body", "m", BODY);
    await engine.loadAttachments("n");
    await ticks();
    expect(asked()).toEqual(["one"]);
  });
});

describe("one allowance, in the bytes that really came", () => {
  it("a retry has what the files in between left it, and what a broken read brought is spent", async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 0, 5) });
    const { engine, asks, item, read, asked } = await rig([photo("one", 10), photo("two", 10), photo("three", 10)]);
    await engine.loadAttachments("m");
    read("m");
    await vi.advanceTimersByTimeAsync(0);
    expect(asks[0]!.arrived(MB)).toBe(true);
    asks[0]!.fail(new MutationRejectedError("nothing came", { code: "timeout", retryable: true }));
    await vi.advanceTimersByTimeAsync(0);
    expect(asks[1]!.arrived(3.5 * MB)).toBe(true);
    asks[1]!.land(bytes(3.5 * MB));
    await vi.advanceTimersByTimeAsync(0);
    expect(asks[2]!.arrived(0.5 * MB), "the third file had more than was left").toBe(true);
    expect(asks[2]!.arrived(0.5 * MB + 1)).toBe(false);
    asks[2]!.fail(new MutationRejectedError("too much", { code: "over_allowance", retryable: false }));
    await vi.advanceTimersByTimeAsync(PART_REASK_DELAYS_MS[0]!);
    engine.reaskDueParts();
    await vi.advanceTimersByTimeAsync(0);
    expect(asked(), "a retry went out with nothing left to spend").toEqual(["one", "two", "three"]);
    expect(item("two")?.state).toBe("ready");
  });

  it("files that say they are small and are not end it at the first, and a transport that counts nothing is counted too", async () => {
    const { engine, asks, item, read, asked } = await rig(["a", "b", "c", "d"].map((id) => photo(id, 10)));
    await engine.loadAttachments("m");
    read("m");
    await ticks();
    asks[0]!.land(bytes(10 * MB));
    for (let i = 0; i < 5; i += 1) { await ticks(); asks[i + 1]?.land(bytes(10 * MB)); }
    expect(asked()).toEqual(["a"]);
    expect(item("a"), "a file past the allowance was kept").toMatchObject({ state: "idle" });
    expect(item("a")?.blob).toBeUndefined();
  });
});

describe("one allowance where the shell fetches the files", () => {
  it("files that say they are small and are not end it at the first, which the shell lets go", async () => {
    const { engine, item } = await rig(["a", "b", "c", "d"].map((id) => photo(id, 10)));
    const staged: string[] = [];
    const released: string[] = [];
    let size = 10 * MB;
    const stage = async (id: string): Promise<StagedPreview> => {
      staged.push(id);
      return { kind: "url", url: `held:${id}`, size, release: () => { released.push(id); } };
    };
    engine.stagePartsWith(stage);
    await engine.loadAttachments("m");
    engine.readAhead({
      messageId: "m", may: () => true, read: (file) => engine.stageAttachment("m", file.id, () => stage(file.id), { ahead: true }),
    });
    await ticks();
    expect([staged, released], "the size the shell answered was not counted").toEqual([["a"], ["a"]]);
    expect(item("a")).toMatchObject({ state: "idle" });
    // A person who asks gets it, whatever its size.
    size = 35 * MB;
    await engine.stageAttachment("m", "a", () => stage("a"), { view: true });
    expect(item("a")?.state).toBe("ready");
    engine.releasePreviews("m");
    expect([item("a")?.state, released], "a file past the bound stayed on disk after its last use").toEqual(["idle", ["a", "a"]]);
  });
});

describe("a person goes first", () => {
  it("a press on the file on its way takes that read over; one on another file does not wait for it", async () => {
    const { engine, asks, item, read, asked } = await rig([photo("one"), photo("two"), photo("three")]);
    await engine.loadAttachments("m");
    read("m");
    await ticks();
    void engine.openAttachment("m", "three");
    await ticks();
    expect(asked()).toEqual(["one", "three"]);
    const look = engine.openAttachment("m", "one", { view: true });
    expect(item("one")).toMatchObject(PRESSED);
    engine.readAhead(null);
    expect(asks[0]!.signal.aborted, "leaving the letter stopped a file somebody asked for").toBe(false);
    asks[0]!.land(bytes(MB));
    await look;
    expect(item("one")?.state).toBe("ready");
    expect(asks).toHaveLength(2);
  });

  it("waits behind the letter's own pictures", async () => {
    const { engine, asks, read, asked } = await rig([
      photo("one"), wire("a", "image/png", 10, { inline: true, contentId: "a@x" }), wire("b", "image/png", 10, { inline: true, contentId: "b@x" }),
    ]);
    await engine.loadAttachments("m");
    void engine.loadInlineImages("m", ["a@x", "b@x"]);
    await ticks();
    read("m");
    await ticks();
    expect(asked()).toEqual(["a"]);
    asks[0]!.land(bytes(10));
    await ticks();
    expect(asked()).toEqual(["a", "b"]);
    asks[1]!.land(bytes(10));
    await ticks();
    expect(asked()).toEqual(["a", "b", "one"]);
  });
});

describe("it stops", () => {
  it("with the letter: the read nobody asked for ends, the next file never begins, and the next letter's begins", async () => {
    const { engine, asks, item, read, asked } = await rig([photo("one"), photo("two")]);
    await engine.loadAttachments("m");
    await engine.loadAttachments("n");
    read("m");
    await ticks();
    read("n");
    await ticks();
    expect(asks[0]!.signal.aborted).toBe(true);
    asks[0]!.land(bytes(MB));
    await ticks();
    expect(item("one")).toMatchObject({ state: "idle" });
    expect(item("one")?.blob).toBeUndefined();
    asks[1]!.land(bytes(MB));
    await ticks();
    expect(asked()).toEqual(["one", "one", "two"]);
    expect(item("one", "n")?.state).toBe("ready");
  });

  it("while the device may not, and goes on from there without a new allowance", async () => {
    const { engine, asks, world, read, asked } = await rig([photo("one", 2 * MB), photo("two", 2 * MB)]);
    await engine.loadAttachments("m");
    read("m");
    await ticks();
    world.may = false;
    engine.recheckAhead();
    expect(asks[0]!.signal.aborted).toBe(true);
    expect(asks[0]!.arrived(2 * MB)).toBe(true);
    asks[0]!.fail(new DOMException("stopped", "AbortError"));
    await ticks();
    engine.recheckAhead();
    await ticks();
    expect(asks).toHaveLength(1);
    world.may = true;
    engine.recheckAhead();
    await ticks();
    expect(asked()).toEqual(["one", "one"]);
    asks[1]!.land(bytes(2 * MB));
    await ticks();
    expect(asks[1]!.arrived(2 * MB)).toBe(true);
    expect(asks, "what was already spent on the stopped read was given back").toHaveLength(2);
  });

  it("at a file that fails, silently: it is asked again by itself, and a press on it asks at once", async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 0, 5) });
    const { engine, asks, item, read, asked } = await rig([photo("one"), photo("two")]);
    await engine.loadAttachments("m");
    read("m");
    await vi.advanceTimersByTimeAsync(0);
    asks[0]!.fail(new MutationRejectedError("nothing came", { code: "timeout", retryable: true }));
    await vi.advanceTimersByTimeAsync(0);
    expect(item("one")).toMatchObject({ state: "idle" });
    expect(item("one")?.reasking).toBeUndefined();
    expect(asked(), "a file that waits held up the one after it").toEqual(["one", "two"]);
    void engine.openAttachment("m", "one");
    expect(item("one")).toMatchObject(PRESSED);
    await vi.advanceTimersByTimeAsync(0);
    expect(asked()).toEqual(["one", "two", "one"]);
    asks[1]!.fail(new MutationRejectedError("gone", { status: 404, code: "not_found", retryable: false }));
    await vi.advanceTimersByTimeAsync(0);
    expect(item("two"), "a file nobody asked for reads as failed").toMatchObject({ state: "idle" });
  });
});

it("the request ends at the bytes it may take, by the size the answer states or by what really came", async () => {
  let cancelled = 0;
  const answer = (stated: string | null) => new Response(
    new ReadableStream<Uint8Array>({ pull: (stream) => stream.enqueue(new Uint8Array(10)), cancel: () => { cancelled += 1; } }),
    { headers: stated === null ? {} : { "content-length": stated } },
  );
  for (const stated of ["500", "20", null]) {
    const adapter = new HttpAdapter({ baseUrl: "http://api.test", fetch: async () => answer(stated) });
    await expect(adapter.fetchAttachment("a", undefined, (came, stated) => Math.max(came, stated ?? 0) <= 100)).rejects.toMatchObject({ code: "over_allowance", retryable: false });
  }
  expect(cancelled).toBe(3);
});

