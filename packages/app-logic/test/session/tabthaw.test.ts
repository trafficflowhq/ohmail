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
  return dial;
}

async function freezeHideResume() {
  await Promise.resolve();
  page.dispatchEvent(new Event("freeze"));
  page.visibilityState = "hidden";
  page.dispatchEvent(new Event("resume"));
}

it("arms a fresh silence wait when a frozen tab resumes out of sight", async () => {
  const dial = setup();
  await freezeHideResume();
  vi.advanceTimersByTime(25_000);
  expect(dial).toHaveBeenCalledTimes(0);
  page.visibilityState = "visible";
  page.dispatchEvent(new Event("visibilitychange"));
  vi.advanceTimersByTime(10_000);
  page.dispatchEvent(new Event("visibilitychange"));
  vi.advanceTimersByTime(14_999);
  expect(dial).toHaveBeenCalledTimes(0);
  vi.advanceTimersByTime(1);
  expect(dial).toHaveBeenCalledTimes(1);
});

it("keeps the wait past the first deadline when a live sync hint arrives", async () => {
  const dial = setup();
  await freezeHideResume();
  page.visibilityState = "visible";
  page.dispatchEvent(new Event("visibilitychange"));
  vi.advanceTimersByTime(10_000);
  receive({ v: 1, t: "sync", owner, family, seq: "1" });
  vi.advanceTimersByTime(15_000);
  expect(dial).toHaveBeenCalledTimes(0);
});
