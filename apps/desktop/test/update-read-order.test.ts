/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";

import { currentUpdateOffer, resetUpdateStoreForTests } from "@ohmail/app-logic/doors/app-update";

import { POLL_EVERY_MS, startUpdateCadence } from "../src/update-cadence.js";
import type { UpdateReport } from "../src/update.js";

const START = Date.parse("2026-09-03T09:00:00Z");

/** The sister test's idle report, with no check allowed so no poll is ever attempted. */
const baseReport = (over: Partial<UpdateReport> = {}): UpdateReport => ({
  version: "0.15.0",
  state: "idle",
  offered: null,
  installKind: "appimage",
  canCheck: false,
  canInstall: false,
  notStartedAt: null,
  pressedAt: null,
  lastCheckedAt: START,
  lastResult: "upToDate",
  closing: false,
  autoInstall: false,
  held: false,
  installsOnQuit: false,
  installFailedAt: null,
  autoInstallsAt: null,
  ...over,
});

const availableReport = (): UpdateReport => baseReport({ state: "available", offered: "0.15.1" });

/** The first read (the launch snapshot) is held; every later read answers available. */
function heldFirstRead(): {
  read: () => Promise<UpdateReport | null>;
  release: (report: UpdateReport | null) => void;
} {
  let calls = 0;
  let release!: (report: UpdateReport | null) => void;
  return {
    read: () => {
      calls += 1;
      return calls === 1
        ? new Promise<UpdateReport | null>((resolve) => {
            release = resolve;
          })
        : Promise.resolve(availableReport());
    },
    release: (report) => release(report),
  };
}

afterEach(() => {
  vi.useRealTimers();
  resetUpdateStoreForTests();
  window.localStorage.clear();
});

describe("reads that answer out of order", () => {
  it("keeps the interval's offer when the pending launch read lands idle after it", async () => {
    vi.useFakeTimers();
    const launch = heldFirstRead();
    const stop = startUpdateCadence({
      now: () => START,
      read: launch.read,
      poll: async () => {},
      listen: async () => () => {},
      hold: async () => {},
      asked: async () => () => {},
      press: async () => {},
    });
    try {
      // Subscription in place and the launch read pending before the first tick issues its own.
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(POLL_EVERY_MS);
      expect(currentUpdateOffer()?.kind).toBe("available");
      expect(currentUpdateOffer()?.version).toBe("0.15.1");
      launch.release(baseReport());
      await vi.advanceTimersByTimeAsync(0);
      expect(currentUpdateOffer()?.kind).toBe("available");
      expect(currentUpdateOffer()?.version).toBe("0.15.1");
    } finally {
      stop();
    }
  });

  it("keeps a report delivered through the subscription while the launch read is pending", async () => {
    vi.useFakeTimers();
    const launch = heldFirstRead();
    let pushed: ((report: UpdateReport) => void) | null = null;
    const stop = startUpdateCadence({
      now: () => START,
      read: launch.read,
      poll: async () => {},
      listen: async (show) => {
        pushed = show;
        return () => {};
      },
      hold: async () => {},
      asked: async () => () => {},
      press: async () => {},
    });
    try {
      await vi.advanceTimersByTimeAsync(0);
      pushed?.(availableReport());
      await vi.advanceTimersByTimeAsync(0);
      expect(currentUpdateOffer()?.kind).toBe("available");
      launch.release(baseReport());
      await vi.advanceTimersByTimeAsync(0);
      expect(currentUpdateOffer()?.kind).toBe("available");
      expect(currentUpdateOffer()?.version).toBe("0.15.1");
    } finally {
      stop();
    }
  });
});