/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ASK_MEMORY_KEY,
  currentUpdateOffer,
  putUpdateAway,
  resetUpdateStoreForTests,
  UPDATE_PERIOD_MS,
} from "@ohmail/app-logic/doors/app-update";
import { resetDurabilityForTest } from "@ohmail/client-engine/durable";

import { startUpdateCadence } from "../src/update-cadence.js";
import type { UpdateReport } from "../src/update.js";

const START = Date.parse("2026-09-03T09:00:00Z");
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

const ready = (): UpdateReport => baseReport({ state: "ready", offered: "0.15.1", canInstall: true });
type Armed = { pushed: (r: UpdateReport) => void; stop: () => void; move: (ms: number) => void };
async function armed(): Promise<Armed> {
  let now = START;
  let pushed!: (report: UpdateReport) => void;
  const stop = startUpdateCadence({
    now: () => now,
    read: async () => null,
    poll: async () => {},
    listen: async (show) => { pushed = show; return () => {}; },
    hold: async () => {},
    asked: async () => () => {},
    press: async () => {},
  });
  await vi.advanceTimersByTimeAsync(0);
  return { pushed, stop, move: (ms) => { now += ms; } };
}

const refuseWrites = (): void => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("the jar is full", "QuotaExceededError");
  });
};

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetUpdateStoreForTests();
  resetDurabilityForTest();
  window.localStorage.clear();
});

describe("a dismissed restart reminder when storage is full", () => {
  it("stays put away when the same ready report replays", async () => {
    vi.useFakeTimers();
    refuseWrites();
    const { pushed, stop } = await armed();
    try {
      pushed(ready());
      expect(currentUpdateOffer()?.version).toBe("0.15.1");
      putUpdateAway();
      expect(currentUpdateOffer()).toBeNull();
      pushed(ready());
      expect(currentUpdateOffer()).toBeNull();
    } finally {
      stop();
    }
  });

  it("stays quiet over a stored moment that lies ahead of the clock", async () => {
    vi.useFakeTimers();
    window.localStorage.setItem(ASK_MEMORY_KEY, JSON.stringify({ "ready:0.15.1": START + 3 * UPDATE_PERIOD_MS }));
    refuseWrites();
    const { pushed, stop } = await armed();
    try {
      pushed(ready());
      expect(currentUpdateOffer()?.version).toBe("0.15.1");
      putUpdateAway();
      pushed(ready());
      expect(currentUpdateOffer()).toBeNull();
    } finally {
      stop();
    }
  });

  it("speaks again once a whole period has passed", async () => {
    vi.useFakeTimers();
    refuseWrites();
    const { pushed, stop, move } = await armed();
    try {
      pushed(ready());
      putUpdateAway();
      move(UPDATE_PERIOD_MS);
      pushed(ready());
      expect(currentUpdateOffer()?.version).toBe("0.15.1");
    } finally {
      stop();
    }
  });
});