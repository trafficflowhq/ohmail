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

// One fake stream every case shares; its readyState moves by hand.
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
let dials = 0;
let wake: WakeStreamLike | undefined;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  vi.stubGlobal("BroadcastChannel", Channel);
  dials = 0;
  stream.readyState = 0;
  stream.listeners.clear();
});
afterEach(() => {
  wake?.close();
  wake = undefined;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function setup(): WakeStreamLike {
  const page = Object.assign(new EventTarget(), { visibilityState: "visible" });
  wake = sharedWake(
    () => {
      dials += 1;
      return stream;
    },
    {
      owner,
      family,
      visibility: page,
      window: page,
      locks: () => ({ request: () => new Promise<never>(() => {}) }),
      holds: () => true,
      signedOut: () => () => {},
    },
  )();
  return wake;
}

function record(target: WakeStreamLike): string[] {
  const heard: string[] = [];
  for (const event of ["open", "ready", "error"] as const)
    target.addEventListener(event, () => heard.push(event));
  return heard;
}

const hint = (t: "ping" | "down", seq: string) => ({ v: 1, t, owner, family, seq });
const fire = (type: string) => stream.listeners.get(type)?.forEach((listener) => listener());

it("the follower that heard a peer open dials its recovery as connecting", async () => {
  const heard = record(setup());
  await Promise.resolve();
  receive(hint("ping", "1"));
  receive(hint("down", "000"));
  expect(dials).toBe(1);
  expect(wake?.readyState).toBe(0);
  expect(heard).toEqual(["open", "ready", "error"]);
  stream.readyState = 1;
  fire("open");
  fire("ready");
  expect(wake?.readyState).toBe(1);
  expect(heard).toEqual(["open", "ready", "error", "open", "ready"]);
});

it("a rollback with nothing open starts connecting without an error", async () => {
  const heard = record(setup());
  await Promise.resolve();
  receive(hint("down", "000"));
  expect(dials).toBe(1);
  expect(wake?.readyState).toBe(0);
  expect(heard).toEqual([]);
});
