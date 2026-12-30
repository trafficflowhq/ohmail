import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sharedWake } from "../src/session/shared-wake.js";
import { startSyncScheduler } from "../src/session/sync-scheduler.js";
import type { OhmailEngine } from "@ohmail/client-engine";

const owner = "mailbox";
const family = "browser";
const peers = new Set<Channel>();
const sent: unknown[] = [];
class Channel {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  constructor(readonly name: string) {
    peers.add(this);
  }
  close() {
    peers.delete(this);
  }
  postMessage(data: unknown) {
    sent.push(data);
    for (const p of [...peers]) if (this !== p && this.name === p.name) p.onmessage?.({ data });
  }
}
class Page extends EventTarget {
  visibilityState = "visible";
  hide() {
    this.visibilityState = "hidden";
    this.dispatchEvent(new Event("visibilitychange"));
  }
}
let tail = Promise.resolve();
const requests: LockOptions[] = [];
const locks = {
  request(name: string, opts: LockOptions, fn: () => Promise<void>) {
    expect(name).toBe("ohmail-wait:mailbox:browser");
    requests.push(opts);
    tail = tail.then(() => {
      if (!opts.signal?.aborted) return fn();
    });
    return tail;
  },
};
let held = 0;
let peak = 0;
let dials = 0;
const cleanup: Array<() => void> = [];
function tab(refuse = false, visible = true) {
  const page = new Page();
  let mine = true;
  let signOut!: () => void;
  let source!: ReturnType<typeof real>;
  function real() {
    dials++;
    peak = Math.max(peak, ++held);
    const bus = new EventTarget();
    let state = 0;
    const close = () => {
      if (state !== 2) held--;
      state = 2;
    };
    const emit = (event: string) => bus.dispatchEvent(new Event(event));
    void Promise.resolve().then(() => {
      if (state === 2) return;
      if (refuse) {
        close();
        emit("error");
        return;
      }
      state = 1;
      emit("open");
      emit("ready");
    });
    source = {
      get readyState() {
        return state;
      },
      addEventListener: bus.addEventListener.bind(bus),
      close,
      emit,
    };
    return source;
  }
  const make = sharedWake(real, {
    owner,
    family,
    visibility: visible ? page : null,
    window: page,
    locks: () => navigator.locks,
    holds: () => mine,
    signedOut(cb) {
      signOut = cb;
      return () => {};
    },
  });
  const wake = make();
  cleanup.push(() => wake.close());
  return {
    page,
    wake,
    make,
    send: () => source.emit("sync"),
    frame: (type: string) => source.emit(type),
    change: () => {
      mine = false;
    },
    signOut: () => signOut(),
  };
}
beforeEach(() => {
  vi.useFakeTimers({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
      "setImmediate",
      "clearImmediate",
      "Date",
      "performance",
    ],
  });
  vi.stubGlobal("navigator", { locks });
  vi.stubGlobal("BroadcastChannel", Channel);
  dials = peak = held = 0;
  tail = Promise.resolve();
  sent.length = requests.length = 0;
});
afterEach(() => {
  for (const stop of cleanup.splice(0)) stop();
  peers.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
const advance = (ms = 1) => vi.advanceTimersByTimeAsync(ms);

it("keeps one wait for six tabs and hands over on close without a stampede", async () => {
  const tabs = Array.from({ length: 6 }, () => tab());
  await advance();
  expect(held).toBe(1);
  const reads = tabs.map(({ wake }) => {
    const read = vi.fn();
    wake.addEventListener("sync", read);
    return read;
  });
  tabs[0]!.send();
  await advance(2000);
  for (const read of reads) expect(read).toHaveBeenCalledOnce();
  tabs[0]!.wake.close();
  await advance(2100);
  expect(held).toBe(1);
  expect(peak).toBeLessThanOrEqual(2);
  expect(requests.every((o) => !o.steal && o.signal)).toBe(true);
});

it("requires leader proof and ignores foreign and malformed hints", async () => {
  const leader = tab();
  await advance();
  const follower = tab();
  expect(follower.wake.silenceMs).toBe(25_000);
  const read = vi.fn();
  follower.wake.addEventListener("sync", read);
  const channel = new Channel("ohmail-wake:mailbox");
  const hint = { v: 1, t: "sync", owner, family, seq: "1" };
  for (const bad of [
    { owner: "other" },
    { family: "another" },
    { v: 2 },
    { seq: "bad" },
    { extra: true },
    { t: "stop" },
  ])
    channel.postMessage({ ...hint, ...bad });
  expect(read).not.toHaveBeenCalled();
  expect(follower.wake.readyState).toBe(0);
  await advance(10_000);
  expect(follower.wake.readyState).toBe(1);
  expect(sent.at(-1)).toEqual({ ...hint, t: "ping", seq: "0" });
  leader.send();
  expect(read).toHaveBeenCalledOnce();
});

it("withdraws hidden contenders and releases a hidden leader after two seconds", async () => {
  const [a, b, c] = [tab(), tab(), tab()];
  await advance();
  b.page.hide();
  expect(requests[1]!.signal!.aborted).toBe(true);
  a.page.hide();
  await advance(1999);
  expect(dials).toBe(1);
  await advance(2001);
  expect(dials).toBe(2);
  expect(held).toBe(1);
  c.page.dispatchEvent(new Event("freeze"));
  expect(held).toBe(0);
});

it("releases an invisible grant and a pagehide immediately", async () => {
  const first = tab();
  first.page.visibilityState = "hidden";
  const next = tab();
  await advance();
  expect(held).toBe(1);
  next.page.dispatchEvent(new Event("pagehide"));
  expect(held).toBe(0);
});

it("opens independent real waits within the silence bound even with a stuck lock", async () => {
  const leader = tab();
  const followers = [tab(), tab()];
  await advance();
  peers.values().next().value!.postMessage = () => {};
  await advance(25_000);
  expect(held).toBe(3);
  for (const f of followers) {
    const read = vi.fn();
    f.wake.addEventListener("sync", read);
    f.send();
    expect(read).toHaveBeenCalledOnce();
  }
  leader.wake.close();
});

it("keeps refusal backoff in one tab and never broadcasts a departure", async () => {
  const tabs = Array.from({ length: 6 }, () => tab(true));
  const drains = setInterval(() => {
    for (const { wake } of tabs) wake.settled?.();
  }, 8_000);
  await advance(300_000);
  clearInterval(drains);
  expect(dials).toBeGreaterThanOrEqual(5);
  expect(dials).toBeLessThanOrEqual(6);
  expect(requests).toHaveLength(tabs.length);
  expect(sent.some((x) => (x as { t: string }).t === "down")).toBe(false);
  expect(tabs.every((t) => t.wake.readyState !== 1)).toBe(true);
});

it.each(["missing", "throws", "no channel", "no visibility"])(
  "uses three independent waits with %s",
  async (reason) => {
    if (reason === "missing") vi.stubGlobal("navigator", {});
    if (reason === "throws")
      vi.stubGlobal("navigator", {
        get locks() {
          throw new Error("denied");
        },
      });
    if (reason === "no channel") vi.stubGlobal("BroadcastChannel", undefined);
    for (let i = 0; i < 3; i++) tab(false, reason !== "no visibility");
    await advance();
    expect(held).toBe(3);
  },
);

it("stops on a changed jar before forwarding, and listens for sign-out", async () => {
  const leader = tab();
  const follower = tab();
  await advance();
  const read = vi.fn();
  follower.wake.addEventListener("sync", read);
  leader.change();
  leader.send();
  expect(read).not.toHaveBeenCalled();
  expect(sent.at(-1)).toMatchObject({ t: "down" });
  await advance(2100);
  expect(held).toBe(1);
  follower.signOut();
  await advance(1000);
  expect(held).toBe(0);
});

it("keeps the poll floor before proof and coalesces a burst into at most two drains", async () => {
  tab();
  await advance();
  const follower = tab();
  const syncOnce = vi.fn(async () => {});
  const engine = {
    syncOnce,
    readUnderWay: () => null,
    hydrate: async () => {},
    prefetchRecentBodies: () => {},
    stopEagerBodies: () => {},
  } as unknown as OhmailEngine;
  const stop = startSyncScheduler(engine, { wake: () => follower.wake, visibility: follower.page });
  cleanup.push(stop);
  await advance(8100);
  expect(syncOnce.mock.calls.length).toBeGreaterThan(1);
  await advance(2000);
  syncOnce.mockClear();
  const channel = new Channel("ohmail-wake:mailbox");
  for (let i = 0; i < 100; i++) {
    channel.postMessage({ v: 1, t: "sync", owner, family, seq: String(i) });
    await advance(10);
  }
  expect(syncOnce.mock.calls.length).toBeGreaterThan(0);
  expect(syncOnce.mock.calls.length).toBeLessThanOrEqual(2);
});

it.each(["stream gap", "lock loss"])("drains already open followers after a %s", async (gap) => {
  const [first, next, other] = [tab(), tab(), tab()];
  await advance(2000);
  const read = vi.fn();
  other.wake.addEventListener("sync", read);
  expect(other.wake.readyState).toBe(1);
  if (gap === "stream gap") {
    first.frame("error");
    first.frame("open");
    first.frame("ready");
  } else {
    // Simulate the browser reclaiming a dead tab's lock without any departure message.
    peers.values().next().value!.postMessage = () => {};
    first.wake.close();
  }
  await advance(1900);
  expect(next.wake.readyState).toBe(1);
  expect(read).toHaveBeenCalledOnce();
  expect(held).toBe(1);
});

it("waits for a successful drain before asking again after a refusal", async () => {
  const first = tab(true);
  await advance(180_000);
  expect(dials).toBe(1);
  first.wake.settled?.();
  await advance();
  expect(dials).toBe(2);
});

it.each([
  ["freeze", "resume"],
  ["pagehide", "pageshow"],
])("restores immediately after %s without refusal", async (hide, show) => {
  const leader = tab();
  await advance();
  const error = vi.fn();
  leader.wake.addEventListener("error", error);
  leader.page.dispatchEvent(new Event(hide));
  expect(held).toBe(0);
  expect(error).not.toHaveBeenCalled();
  leader.page.dispatchEvent(new Event(show));
  await advance();
  expect(held).toBe(1);
  expect(leader.wake.readyState).toBe(1);
});

it("retries a refused leader after a settled drain despite a backward clock change", async () => {
  const leader = tab(true);
  await advance();
  vi.setSystemTime(Date.now() - 90_000);
  await advance(68_000);
  leader.wake.settled?.();
  await advance();
  expect(dials).toBe(2);
});

it("reports a lost session at construction to the new listener without dialing", async () => {
  const first = tab();
  first.wake.close();
  first.change();
  const wake = first.make();
  cleanup.push(() => wake.close());
  const refused = vi.fn();
  wake.addEventListener("error", refused);
  await advance();
  expect(wake.readyState).toBe(2);
  expect(refused).toHaveBeenCalledOnce();
  expect(peers.size).toBe(0);
  expect(dials).toBe(0);
});
