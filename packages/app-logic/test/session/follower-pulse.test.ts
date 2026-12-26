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

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  vi.stubGlobal("BroadcastChannel", Channel);
});
afterEach(() => {
  close();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function hint(seq: string) {
  return { v: 1, t: "sync" as const, owner, family, seq };
}

function setup() {
  const page = Object.assign(new EventTarget(), { visibilityState: "visible" });
  const spy = vi.fn();
  const make = sharedWake(() => ({ readyState: 0, addEventListener: () => {}, close: () => {} }), {
    owner,
    family,
    visibility: page,
    window: page,
    locks: () => ({ request: () => new Promise<never>(() => {}) }),
    holds: () => true,
    signedOut: () => () => {},
  });
  const wake = make();
  wake.addEventListener("sync", spy);
  close = () => wake.close();
  return spy;
}

it("syncs at once when the clock is corrected backwards", () => {
  const spy = setup();
  vi.setSystemTime(5_000_000);
  receive(hint("1"));
  expect(spy).toHaveBeenCalledTimes(1);
  vi.setSystemTime(1_400_000);
  receive(hint("2"));
  expect(spy).toHaveBeenCalledTimes(2);
});

it("lets the following hint wait out the trailing second, not the corrected clock", () => {
  const spy = setup();
  vi.setSystemTime(5_000_000);
  receive(hint("1"));
  vi.setSystemTime(1_400_000);
  receive(hint("2"));
  expect(spy).toHaveBeenCalledTimes(2);
  receive(hint("3"));
  vi.advanceTimersByTime(999);
  expect(spy).toHaveBeenCalledTimes(2);
  vi.advanceTimersByTime(1);
  expect(spy).toHaveBeenCalledTimes(3);
});
