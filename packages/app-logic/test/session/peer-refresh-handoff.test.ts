import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sharedWake } from "../../src/session/shared-wake.js";
import type { WakeStreamLike } from "../../src/session/sync-scheduler.js";

const owner = "mailbox";
const family = "browser";

let receive: (data: unknown) => void;
class Channel {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  postMessage = vi.fn();
  close = vi.fn();
  constructor(_name: string) {
    receive = (data) => this.onmessage?.({ data });
  }
}

// The same hand-moved stream as the peer-floor test; here it stays quiet.
const stream = {
  readyState: 0,
  listeners: new Map<string, Array<() => void>>(),
  addEventListener(type: string, listener: () => void) {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  },
  close: vi.fn(),
};
let wake: WakeStreamLike | undefined;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  vi.stubGlobal("BroadcastChannel", Channel);
  stream.readyState = 0;
  stream.listeners.clear();
});
afterEach(() => {
  wake?.close();
  wake = undefined;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const hint = (seq: string) => ({ v: 1, t: "sync" as const, owner, family, seq });
const fire = (type: string) => stream.listeners.get(type)?.forEach((listener) => listener());

function setup() {
  // The lock ask stays pending; the saved wrapper grants it with a fake lock.
  let granted: ((lock: Lock) => Promise<void>) | undefined;
  const page = Object.assign(new EventTarget(), { visibilityState: "visible" });
  const sync = vi.fn();
  const open = vi.fn();
  wake = sharedWake(() => stream, {
    owner,
    family,
    visibility: page,
    window: page,
    locks: () => ({
      request: (_name: string, _options: LockOptions, cb: (lock: Lock) => Promise<void>) => {
        granted = cb;
        return new Promise<never>(() => {});
      },
    }),
    holds: () => true,
    signedOut: () => () => {},
  })();
  wake.addEventListener("sync", sync);
  wake.addEventListener("open", open);
  const grant = () => {
    void granted?.({ name: "takeover", mode: "exclusive" });
  };
  return { sync, open, grant };
}

it("a grant landing before the trailing second still delivers the refresh already owed", async () => {
  const { sync, grant } = setup();
  await Promise.resolve();
  receive(hint("1"));
  receive(hint("2"));
  grant();
  vi.advanceTimersByTime(999);
  expect(sync).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(1);
  expect(sync).toHaveBeenCalledTimes(2);
});

it("a source open before the deadline takes the place of the trailing refresh", async () => {
  const { sync, open, grant } = setup();
  await Promise.resolve();
  receive(hint("1"));
  receive(hint("2"));
  grant();
  stream.readyState = 1;
  fire("open");
  vi.advanceTimersByTime(1000);
  expect(sync).toHaveBeenCalledTimes(1);
  expect(open).toHaveBeenCalledTimes(2);
});
