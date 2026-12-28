import { expect, it, vi } from "vitest";
import { WINDOW_ATTENTION_PATH, startWindowAttentionRelay } from "../src/window-attention.js";
import { sharedWake } from "@ohmail/app-logic/session/shared-wake";
// Sleep pauses the monotonic clock but not the wall clock; both waits must wake on the wall clock.
const settle = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
it("the window reports input after a day of sleep, and stays capped within a spell of reading", async () => {
  const target = new EventTarget();
  const posted: string[] = [];
  let clock = 0;
  let wall = 0;
  const wallSpy = vi.spyOn(Date, "now").mockImplementation(() => wall);
  const hit = (kind: string): Promise<void> => { target.dispatchEvent(new Event(kind)); return settle(); };
  const stop = startWindowAttentionRelay({
    target,
    isCloudDoor: async () => true,
    post: async (path) => void posted.push(path),
    now: () => clock,
  });
  try {
    clock = 100;
    await hit("pointerdown");
    expect(posted).toEqual([WINDOW_ATTENTION_PATH]);
    clock = 150;
    wall += 86_400_000;
    await hit("focus");
    expect(posted).toHaveLength(2);
    clock = 200;
    wall += 50;
    await hit("keydown");
    expect(posted).toHaveLength(2);
    wall -= 3_600_000;
    clock = 4150;
    await hit("wheel");
    expect(posted).toHaveLength(3);
    expect(posted.every((path) => path === WINDOW_ATTENTION_PATH)).toBe(true);
  } finally {
    stop();
    wallSpy.mockRestore();
  }
});
it("a sleeping tab asks again for its refused stream once the wall clock woke past the wait", async () => {
  class Channel {
    postMessage = vi.fn();
    close = vi.fn();
  }
  const listeners = new Map<string, Array<() => void>>();
  const stream = {
    readyState: 0,
    addEventListener: (type: string, listener: () => void) =>
      listeners.set(type, [...(listeners.get(type) ?? []), listener]),
    close: vi.fn(),
  };
  const locks = {
    request: <T,>(_name: string, _options: LockOptions, done: LockGrantedCallback<T>): Promise<T> => {
      void done(true);
      return new Promise<T>(() => {});
    },
  };
  let dials = 0;
  let wall = 0;
  vi.stubGlobal("BroadcastChannel", Channel);
  const wallSpy = vi.spyOn(Date, "now").mockImplementation(() => wall);
  const clockSpy = vi.spyOn(performance, "now").mockReturnValue(100);
  const page = Object.assign(new EventTarget(), { visibilityState: "visible" });
  let wake: { close: () => void; settled?: () => void } | undefined;
  try {
    wake = sharedWake(
      () => {
        dials += 1;
        return stream;
      },
      {
        owner: "mailbox",
        family: "browser",
        visibility: page,
        window: page,
        locks: () => locks,
        holds: () => true,
        signedOut: () => () => {},
      },
    )();
    await settle();
    expect(dials).toBe(1);
    stream.readyState = 2;
    for (const listener of listeners.get("error") ?? []) listener();
    wall = 59_000;
    wake.settled?.();
    expect(dials).toBe(1);
    wall += 86_400_000;
    wake.settled?.();
    expect(dials).toBe(2);
  } finally {
    wake?.close();
    wallSpy.mockRestore();
    clockSpy.mockRestore();
    vi.unstubAllGlobals();
  }
});
