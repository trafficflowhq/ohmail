// @vitest-environment jsdom
/** FILES IN ANOTHER WINDOW HOLD THE RESTART: two windows are two copies of the modules, joined by the channel alone. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const open = new Set<Channel>();
class Channel {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  constructor(readonly name: string) { open.add(this); }
  postMessage(data: unknown): void {
    for (const other of open) if (other !== this && other.name === this.name) other.onmessage?.({ data });
  }
  close(): void { open.delete(this); }
}

/** One window: its own copy of the update store and of the module under test. */
async function windowOf(main: boolean) {
  vi.resetModules();
  const store = await import("@ohmail/app-logic/doors/app-update");
  const { shareHeldFiles } = await import("../src/held-files.js");
  return { ...store, stop: shareHeldFiles(main) };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("BroadcastChannel", Channel);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  open.clear();
});

it("the main window holds the restart while a letter in another window holds files, for hours too", async () => {
  const main = await windowOf(true);
  const other = await windowOf(false);
  const told: unknown[] = [];
  main.subscribeRestartHold((hold) => told.push(hold));

  const release = other.holdFilesForRestart();
  expect(main.restartHold()).toBe("files");
  await vi.advanceTimersByTimeAsync(3 * 60 * 60 * 1000);
  expect(told, "a renewal never lets go in between").toEqual(["files"]);
  release();
  expect(main.restartHold()).toBeNull();
});

it("each window counts for itself, and one that closes lets go at once", async () => {
  const main = await windowOf(true);
  const first = await windowOf(false);
  const second = await windowOf(false);
  const release = first.holdFilesForRestart();
  second.holdFilesForRestart();
  release();
  expect(main.restartHold()).toBe("files");
  window.dispatchEvent(new Event("pagehide"));
  expect(main.restartHold()).toBeNull();
});

it("a refused channel costs the window nothing: startup carries on with a callable cleanup and no timer", async () => {
  class Refused {
    constructor() {
      throw new DOMException("the channel is refused", "SecurityError");
    }
  }
  const working = Channel;
  vi.stubGlobal("BroadcastChannel", Refused);
  try {
    for (const main of [true, false]) {
      const win = await windowOf(main);
      expect(typeof win.stop).toBe("function");
      expect(() => win.stop()).not.toThrow();
      expect(vi.getTimerCount()).toBe(0);
    }
  } finally {
    vi.stubGlobal("BroadcastChannel", working);
  }
});

it("a window that ended without a word holds the restart for two minutes, not for good", async () => {
  const main = await windowOf(true);
  const channel = new Channel("ohmail:held-files");
  channel.postMessage({ from: "gone", holds: true });
  await vi.advanceTimersByTimeAsync(119_000);
  expect(main.restartHold()).toBe("files");
  await vi.advanceTimersByTimeAsync(2_000);
  expect(main.restartHold()).toBeNull();
});
