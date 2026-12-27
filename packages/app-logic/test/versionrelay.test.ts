/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";

import { currentUpdateOffer, resetUpdateStoreForTests } from "../src/doors/app-update.js";
import { BUILD_POLL_MS, startBuildWatch } from "../src/doors/build-watch.js";

/**
 * ═══ A VERSION READ THAT NEVER SETTLES ═══════════════════════════════════════════════════════════
 *
 * A response can arrive whose body never finishes. A read held open like that used to silence
 * every later check for the life of the tab, so the tab could miss every later build. Now the
 * next due check replaces the stalled read, and the stale answer it finally gives can no longer
 * touch an offer.
 */

const START = Date.parse("2026-09-03T09:00:00Z");
const OURS = "aaaa1111";
const NEWER = "dddd4444";

const calls: { signal: AbortSignal | undefined }[] = [];
let settleFirst: (payload: unknown) => void = () => {};

/** First answer: headers ok, body never settles until the test releases it. Later answers: the newer build. */
const fetchImpl = (async (_url: string, init?: RequestInit) => {
  calls.push({ signal: init?.signal });
  if (calls.length === 1) {
    return {
      ok: true,
      json: () =>
        new Promise<unknown>((resolve) => {
          settleFirst = resolve;
        }),
    };
  }
  return { ok: true, json: async () => ({ build: NEWER }) };
}) as unknown as typeof fetch;

afterEach(() => {
  vi.useRealTimers();
  resetUpdateStoreForTests();
  window.localStorage.clear();
});

describe("a version read that never settles", () => {
  it("replaces the stalled read at the next due check and keeps the newer offer", async () => {
    vi.useFakeTimers();
    const stop = startBuildWatch({ token: OURS, fetchImpl, reload: () => {} });

    try {
      await vi.advanceTimersByTimeAsync(BUILD_POLL_MS);
      expect(calls).toHaveLength(1);
      // The in-flight read is kept, not aborted, and a focus in the same moment does not add a call.
      expect(calls[0]?.signal?.aborted).not.toBe(true);
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(0);
      expect(calls).toHaveLength(1);

      // Nor does a return well after the floor: a slow answer may still come.
      await vi.advanceTimersByTimeAsync(BUILD_POLL_MS / 2);
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(0);
      expect(calls).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(BUILD_POLL_MS / 2);
      expect(calls).toHaveLength(2);
      expect(calls[0]?.signal?.aborted).toBe(true);
      expect(currentUpdateOffer()?.version).toBe(NEWER);

      // The stalled body settles late, on the older build; it must not touch the standing offer.
      settleFirst({ build: OURS });
      await vi.advanceTimersByTimeAsync(0);
      expect(currentUpdateOffer()?.version).toBe(NEWER);
    } finally {
      stop();
    }
  });
});
