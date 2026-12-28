import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sharedWake } from "../../src/session/shared-wake.js";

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

let close = () => {};
let page: EventTarget & { visibilityState: string };

function inert() {
  return { readyState: 0, addEventListener: () => {}, close: () => {} };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  vi.stubGlobal("BroadcastChannel", Channel);
});
afterEach(() => {
  close();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function setup() {
  const dial = vi.fn(inert);
  page = Object.assign(new EventTarget(), { visibilityState: "visible" });
  const wake = sharedWake(dial, {
    owner,
    family,
    visibility: page,
    window: page,
    locks: () => ({ request: () => new Promise<never>(() => {}) }),
    holds: () => true,
    signedOut: () => () => {},
  })();
  close = () => wake.close();
  const sync = vi.fn();
  const ping = vi.fn();
  wake.addEventListener("sync", sync);
  wake.addEventListener("ping", ping);
  return { sync, ping };
}

function hint(t: "sync" | "ping", seq: string) {
  receive({ v: 1, t, owner, family, seq });
}

it("syncs once when the leader sequence changes between pings", async () => {
  const { sync, ping } = setup();
  await Promise.resolve();
  hint("ping", "0");
  hint("ping", "1");
  hint("ping", "1");
  expect(sync).toHaveBeenCalledTimes(1);
  expect(ping).toHaveBeenCalledTimes(2);
  vi.advanceTimersByTime(1000);
  expect(sync).toHaveBeenCalledTimes(1);
});

it("coalesces the changed ping into the one-second trailing refresh", async () => {
  const { sync } = setup();
  await Promise.resolve();
  hint("ping", "0");
  hint("sync", "1");
  hint("ping", "1");
  vi.advanceTimersByTime(1000);
  expect(sync).toHaveBeenCalledTimes(1);
  hint("sync", "2");
  hint("ping", "3");
  hint("ping", "3");
  vi.advanceTimersByTime(999);
  expect(sync).toHaveBeenCalledTimes(2);
  vi.advanceTimersByTime(1);
  expect(sync).toHaveBeenCalledTimes(3);
});
