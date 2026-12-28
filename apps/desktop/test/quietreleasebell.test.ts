/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  announceUpdate,
  currentUpdateOffer,
  putUpdateAway,
  resetUpdateStoreForTests,
} from "@ohmail/app-logic/doors/app-update";

import { startUpdateCadence } from "../src/update-cadence.js";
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

/** Arm with inert seams and a listen whose push callback is captured synchronously. */
async function armed(): Promise<{ pushed: (report: UpdateReport) => void; stop: () => void }> {
  let pushed!: (report: UpdateReport) => void;
  const stop = startUpdateCadence({
    now: () => START,
    read: async () => null,
    poll: async () => {},
    listen: async (show) => {
      pushed = show;
      return () => {};
    },
    hold: async () => {},
    asked: async () => () => {},
    press: async () => {},
  });
  await vi.advanceTimersByTimeAsync(0);
  return { pushed, stop };
}

afterEach(() => {
  vi.useRealTimers();
  resetUpdateStoreForTests();
  window.localStorage.clear();
});

describe("a put-away desktop release and the server's own notice", () => {
  it("keeps the server's notice when the put-away release replays", async () => {
    vi.useFakeTimers();
    const { pushed, stop } = await armed();
    try {
      pushed(baseReport({ state: "available", offered: "0.15.1" }));
      expect(currentUpdateOffer()?.version).toBe("0.15.1");
      putUpdateAway();
      announceUpdate({ kind: "serverUpdating", key: "answer:serverUpdating" });
      expect(currentUpdateOffer()?.kind).toBe("serverUpdating");
      pushed(baseReport({ state: "available", offered: "0.15.1" }));
      expect(currentUpdateOffer()?.kind).toBe("serverUpdating");
      expect(currentUpdateOffer()?.key).toBe("answer:serverUpdating");
    } finally {
      stop();
    }
  });

  it("still lets a newer release stand after the server's notice", async () => {
    vi.useFakeTimers();
    const { pushed, stop } = await armed();
    try {
      pushed(baseReport({ state: "available", offered: "0.15.1" }));
      putUpdateAway();
      announceUpdate({ kind: "serverUpdating", key: "answer:serverUpdating" });
      pushed(baseReport({ state: "available", offered: "0.15.2" }));
      expect(currentUpdateOffer()?.kind).toBe("available");
      expect(currentUpdateOffer()?.version).toBe("0.15.2");
    } finally {
      stop();
    }
  });
});