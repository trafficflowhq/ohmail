/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";

import { resetUpdateStoreForTests } from "@ohmail/app-logic/doors/app-update";
import {
  CHECK_EVERY_MS,
  checkDue,
  POLL_EVERY_MS,
  startUpdateCadence,
} from "../src/update-cadence.js";
import type { UpdateReport } from "../src/update.js";

const MINUTE = 60 * 1000;
const START = Date.parse("2026-09-03T09:00:00Z");

/** The sister test's idle report: an open window that has seen no offer. */
const idleReport = (over: Partial<UpdateReport> = {}): UpdateReport => ({
  version: "0.15.0",
  state: "idle",
  offered: null,
  installKind: "appimage",
  canCheck: true,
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

afterEach(() => {
  vi.useRealTimers();
  resetUpdateStoreForTests();
  window.localStorage.clear();
});

describe("the cadence after the clock is put back", () => {
  it("a successful poll buys an hour even when the shell has no newer stamp", async () => {
    vi.useFakeTimers();
    const clock = { at: START };
    const polls: number[] = [];
    const stop = startUpdateCadence({
      now: () => clock.at,
      read: async () => idleReport(),
      poll: async () => {
        polls.push(polls.length);
      },
      listen: async () => () => {},
      hold: async () => {},
      asked: async () => () => {},
      press: async () => {},
    });
    try {
      // The window and its last check are dated a day ahead; the clock is corrected back.
      clock.at -= 24 * 60 * MINUTE;
      const counts: number[] = [];
      for (let tick = 0; tick < 5; tick++) {
        clock.at += POLL_EVERY_MS;
        await vi.advanceTimersByTimeAsync(POLL_EVERY_MS);
        counts.push(polls.length);
      }
      // One poll at once, then the hour it bought — not a poll at every tick.
      expect(counts).toEqual([1, 1, 1, 1, 2]);
    } finally {
      stop();
    }
  });

  it("an ordinary window is still due exactly when the hour is spent", () => {
    expect(checkDue(idleReport(), START + CHECK_EVERY_MS - 1, START)).toBe(false);
    expect(checkDue(idleReport(), START + CHECK_EVERY_MS, START)).toBe(true);
  });
});