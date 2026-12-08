/**
 * THE BRIDGE, OVER DOUBLES OF BOTH SIDES. The page's client (`web/src/bridge.ts`) against a native
 * double that joins pieces the way the native module does and answers through the same framing the
 * app's native side uses. A body crosses whole in both directions whatever its size; an answer of
 * another epoch never reaches this page; a request the page stops waiting for is cancelled.
 */
import { describe, expect, it } from "vitest";
import { PIECE_BYTES, readRequest } from "../src/shell/bridge-kinds";
import { framesOf, GATHERED_TOTAL_MAX, GATHERING_MAX, JOINED_MAX, Joiner } from "../src/shell/framing";
import { BridgeRefused, createBridge } from "../web/src/bridge";
import type { PagePort } from "../web/src/port";

/** A native double: joins what the page posts, answers with `reply`, frames what it sends. */
function nativeDouble(epoch: string, reply: (req: Record<string, unknown>) => object | null) {
  const toPage = new Set<(text: string) => void>();
  const seen: Record<string, unknown>[] = [];
  const joiner = new Joiner(epoch);
  let frames = 0;
  const deliver = (text: string) => queueMicrotask(() => toPage.forEach((take) => take(text)));
  const port: PagePort = {
    post(text) {
      frames += 1;
      let m = JSON.parse(text) as Record<string, unknown>;
      if (m.kind === "piece" || m.kind === "joined") {
        const whole = joiner.take(m);
        if (whole === null) return;
        m = JSON.parse(whole) as Record<string, unknown>;
      }
      const req = readRequest(m);
      if ("refused" in req) throw new Error(`the guard refused a page request: ${req.refused}`);
      seen.push(m);
      const answer = reply(m);
      if (answer === null) return;
      const text2 = JSON.stringify({ ...answer, id: m.id, epoch: (answer as { epoch?: string }).epoch ?? epoch });
      for (const f of framesOf(text2, m.id as number, epoch)) deliver(f);
    },
    listen(take) {
      toPage.add(take);
      return () => toPage.delete(take);
    },
  };
  return { port, seen, frames: () => frames, send: deliver };
}

/** Every byte value, over and over, to `n` bytes. */
function everyByte(n: number): Uint8Array {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i += 1) out[i] = i % 256;
  return out;
}
const b64 = (u: Uint8Array) => Buffer.from(u).toString("base64");
const bytesOf = (s: string) => new Uint8Array(Buffer.from(s, "base64"));

describe("the bridge between the page and the native side", () => {
  it("carries a 1 MB body of every byte value to native and back, whole", async () => {
    const sent = everyByte(1024 * 1024);
    const native = nativeDouble("e1", (req) => ({
      ok: true, status: 200, headers: [["content-type", "application/octet-stream"]],
      body: (req.body as { as: string; b64: string }),
    }));
    const bridge = createBridge(native.port, "e1");
    const answer = await bridge.request("http", {
      scope: "p0", method: "PUT", path: "/files/a1", headers: [["content-type", "application/octet-stream"]],
      body: { as: "b64", b64: b64(sent) },
    });
    expect(native.frames()).toBeGreaterThan(Math.ceil((sent.length * 4) / 3 / PIECE_BYTES));
    expect(native.seen[0]).toMatchObject({ kind: "http", path: "/files/a1" });
    expect(answer.status).toBe(200);
    const back = answer.body;
    expect(back?.as).toBe("b64");
    expect(bytesOf((back as { b64: string }).b64)).toEqual(sent);
  });

  it("drops an answer or an event of another epoch; this page's own arrive", async () => {
    const native = nativeDouble("e2", () => null);
    let now = 0;
    const timers: { at: number; fn: () => void }[] = [];
    const bridge = createBridge(native.port, "e2", {
      setTimeout: (fn, ms) => timers.push({ at: now + ms, fn }),
      clearTimeout: () => {},
    });
    const events: string[] = [];
    bridge.on((e) => events.push(e.type));
    const asked = bridge.request("config", {}, { deadlineMs: 1000 });
    native.send(JSON.stringify({ id: 1, epoch: "e-old", ok: true, scope: "p1" }));
    native.send(JSON.stringify({ type: "network", epoch: "e-old", online: false }));
    native.send(JSON.stringify({ type: "network", epoch: "e2", online: true }));
    await Promise.resolve();
    await Promise.resolve();
    expect(events).toEqual(["network"]);
    expect(bridge.dropped()).toBe(2);
    native.send(JSON.stringify({ id: 1, epoch: "e2", ok: true, scope: "p2" }));
    await expect(asked).resolves.toMatchObject({ scope: "p2" });
  });

  it("cancels a request the page stops waiting for, by abort or by its deadline", async () => {
    const native = nativeDouble("e3", () => null);
    const fire: (() => void)[] = [];
    const bridge = createBridge(native.port, "e3", { setTimeout: (fn) => fire.push(fn), clearTimeout: () => {} });
    const stop = new AbortController();
    const aborted = bridge.request("http", { scope: "p0", method: "GET", path: "/sync", headers: [], body: null }, { signal: stop.signal });
    stop.abort();
    await expect(aborted).rejects.toEqual(new BridgeRefused("aborted"));
    expect(native.seen.at(-1)).toMatchObject({ kind: "cancel", of: 1 });

    const slow = bridge.request("http", { scope: "p0", method: "GET", path: "/sync", headers: [], body: null });
    fire.at(-1)!();
    await expect(slow).rejects.toEqual(new BridgeRefused("deadline"));
    expect(native.seen.at(-1)).toMatchObject({ kind: "cancel" });
    expect(native.seen.filter((m) => m.kind === "cancel")).toHaveLength(2);
  });

  it("turns a native refusal into a refusal the page can read", async () => {
    const native = nativeDouble("e4", () => ({ ok: false, refused: "notRelayed" }));
    const bridge = createBridge(native.port, "e4");
    await expect(bridge.request("http", { scope: "p0", method: "POST", path: "/auth/logout", headers: [], body: null }))
      .rejects.toEqual(new BridgeRefused("notRelayed"));
  });
});

describe("the joiner's bounds over every message at once", () => {
  it("holds at most GATHERING_MAX messages open, and drops a new one past it", () => {
    let dropped = 0;
    const joiner = new Joiner("e1", () => { dropped += 1; });
    for (let id = 1; id <= GATHERING_MAX; id += 1) joiner.take({ kind: "piece", id, epoch: "e1", seq: 0, chunk: "a" });
    expect(dropped).toBe(0);
    joiner.take({ kind: "piece", id: GATHERING_MAX + 1, epoch: "e1", seq: 0, chunk: "a" });
    expect(dropped).toBe(1);
    expect(joiner.take({ kind: "joined", id: GATHERING_MAX + 1, epoch: "e1", count: 1 })).toBeNull();
    expect(joiner.take({ kind: "joined", id: 1, epoch: "e1", count: 1 })).toBe("a");
  });

  it("drops the piece that would take every open message together past GATHERED_TOTAL_MAX", () => {
    let dropped = 0;
    const joiner = new Joiner("e1", () => { dropped += 1; });
    const piece = "x".repeat(PIECE_BYTES);
    const half = GATHERED_TOTAL_MAX / 2 / PIECE_BYTES;
    for (const id of [1, 2]) {
      for (let seq = 0; seq < half; seq += 1) joiner.take({ kind: "piece", id, epoch: "e1", seq, chunk: piece });
    }
    expect(dropped).toBe(0);
    joiner.take({ kind: "piece", id: 3, epoch: "e1", seq: 0, chunk: "y" });
    expect(dropped).toBe(1);
    expect(joiner.take({ kind: "joined", id: 1, epoch: "e1", count: half })?.length).toBe(GATHERED_TOTAL_MAX / 2);
  });
});

/**
 * Feeds `count` copies of `chunk` as message `id`'s pieces, then its head; the joined text's length, or null.
 * A length, not the text: a failure prints what it compared, and a text of this size cannot be printed.
 */
function feed(joiner: Joiner, id: number, chunk: string, count: number): number | null {
  for (let seq = 0; seq < count; seq += 1) joiner.take({ kind: "piece", id, epoch: "e1", seq, chunk });
  return joiner.take({ kind: "joined", id, epoch: "e1", count })?.length ?? null;
}

const utf8 = (s: string): number => new TextEncoder().encode(s).byteLength;
const LONE_HALF = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

describe("the joiner's bounds in bytes and in pieces", () => {
  it("drops a message of three-byte characters within the code-unit bound but past JOINED_MAX bytes", () => {
    let dropped = 0;
    const joiner = new Joiner("e1", () => { dropped += 1; });
    const piece = "\u20ac".repeat(PIECE_BYTES);
    const count = Math.ceil(JOINED_MAX / utf8(piece)) + 4;
    expect(count * piece.length, "the message is within the old bound of code units").toBeLessThan(JOINED_MAX);
    expect(feed(joiner, 1, piece, count)).toBeNull();
    expect(dropped).toBeGreaterThan(0);
  });

  it("drops a piece whose own UTF-8 size is past the bound of one piece", () => {
    let dropped = 0;
    const joiner = new Joiner("e1", () => { dropped += 1; });
    expect(feed(joiner, 1, "\u20ac".repeat(PIECE_BYTES + 1), 1)).toBeNull();
    expect(dropped).toBeGreaterThan(0);
  });

  it("drops a message cut into more pieces than any message within JOINED_MAX needs", () => {
    let dropped = 0;
    const joiner = new Joiner("e1", () => { dropped += 1; });
    const most = JOINED_MAX / PIECE_BYTES + 1;
    expect(feed(joiner, 1, "a", most)).toBe(most);
    expect(dropped).toBe(0);
    expect(feed(joiner, 2, "a", most + 1)).toBeNull();
    expect(dropped).toBeGreaterThan(0);
  });

  it("still joins an ordinary message of every width of character, never cutting a pair in two", () => {
    const joiner = new Joiner("e1");
    // The first cut falls between the two halves of the first pair.
    const text = "a".repeat(PIECE_BYTES - 1) + "\u{1F600}" + "\u00e9\u20ac\u{1F600}".repeat(PIECE_BYTES);
    const frames = framesOf(text, 7, "e1");
    expect(frames.length).toBeGreaterThan(2);
    let joined: string | null = null;
    for (const f of frames) {
      const m = JSON.parse(f) as { chunk?: string };
      if (typeof m.chunk === "string") expect(LONE_HALF.test(m.chunk), "a piece holds half a pair").toBe(false);
      joined = joiner.take(m) ?? joined;
    }
    expect(joined === text, "the joined text is the text sent").toBe(true);
  });

  it("the page drops an answer cut into too many pieces, or past the byte bound, and still takes an ordinary one", async () => {
    const native = nativeDouble("e5", () => null);
    const bridge = createBridge(native.port, "e5", { setTimeout: () => 0, clearTimeout: () => {} });
    const many = bridge.request("config", {});
    const wide = bridge.request("config", {});
    let settled = 0;
    for (const p of [many, wide]) void p.then(() => { settled += 1; }, () => {});
    /** Answer `id` as one message cut into `count` middle pieces of `chunk`, framed as the native side would cut it. */
    const answerIn = (id: number, chunk: string, count: number) => {
      const parts = [`{"id":${id},"epoch":"e5","ok":true,"scope":"`, ...Array<string>(count).fill(chunk), '"}'];
      parts.forEach((c, seq) => native.send(JSON.stringify({ id, epoch: "e5", kind: "piece", seq, chunk: c })));
      native.send(JSON.stringify({ id, epoch: "e5", kind: "joined", count: parts.length }));
    };
    answerIn(1, "a", JOINED_MAX / PIECE_BYTES + 1);
    const threeBytes = "\u20ac".repeat(PIECE_BYTES);
    answerIn(2, threeBytes, Math.ceil(JOINED_MAX / utf8(threeBytes)) + 4);
    await new Promise((r) => setTimeout(r, 0));
    expect(settled, "an answer past a bound reached the page").toBe(0);
    expect(bridge.dropped()).toBeGreaterThan(0);

    const scope = "p\u20ac\u{1F600}".repeat(PIECE_BYTES);
    for (const id of [1, 2]) for (const f of framesOf(JSON.stringify({ id, epoch: "e5", ok: true, scope }), id, "e5")) native.send(f);
    for (const p of [many, wide]) expect(((await p) as { scope?: unknown }).scope === scope, "the ordinary answer").toBe(true);
  });
});
