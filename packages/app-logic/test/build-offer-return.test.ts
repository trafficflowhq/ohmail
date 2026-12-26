/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  announceUpdate,
  currentUpdateOffer,
  resetUpdateStoreForTests,
  type UpdateOffer,
} from "../src/doors/app-update.js";
import { BUILD_POLL_MS, startBuildWatch } from "../src/doors/build-watch.js";

/**
 * ═══ THE ORIGIN COMES BACK TO THE BUILD THIS TAB RUNS ═════════════════════════════════════════
 *
 * A deployment can move on and then roll back while the tab lives. When the origin serves the
 * build this tab already runs again, the reload offer the watch raised must go away: reloading
 * would fetch the build that is already running. A server's own answer — the more exact sentence
 * for the same remedy — stands untouched.
 */

const START = Date.parse("2026-09-03T09:00:00Z");
const OURS = "aaaa1111";
const THEIRS = "bbbb2222";

/** A fetch that answers whichever token the case has set at the moment. */
function feed(served: () => string | null): typeof fetch {
  return (async () => ({
    ok: true,
    json: async () => (served() === null ? {} : { build: served() }),
  })) as unknown as typeof fetch;
}

/** Advance the fake clock AND the seam the watch reads, then let the pending promises settle. */
async function tick(clock: { at: number }, by: number): Promise<void> {
  clock.at += by;
  await vi.advanceTimersByTimeAsync(by);
}

afterEach(() => {
  vi.useRealTimers();
  resetUpdateStoreForTests();
  window.localStorage.clear();
});

describe("a return to the build this tab runs", () => {
  it("withdraws the reload offer the watch raised", async () => {
    vi.useFakeTimers();
    const clock = { at: START };
    let served = THEIRS;
    const reload = vi.fn();
    const stop = startBuildWatch({ token: OURS, fetchImpl: feed(() => served), now: () => clock.at, reload });

    await tick(clock, BUILD_POLL_MS);
    expect(currentUpdateOffer()?.kind).toBe("reload");
    expect(currentUpdateOffer()?.version).toBe(THEIRS);

    // The deployment rolls back to the build this tab loaded from.
    served = OURS;
    await tick(clock, BUILD_POLL_MS);
    expect(currentUpdateOffer()).toBeNull();
    expect(reload).not.toHaveBeenCalled();
    stop();
  });

  it("leaves a server's own answer standing when the origin returns", async () => {
    vi.useFakeTimers();
    const clock = { at: START };
    let served = THEIRS;
    const stop = startBuildWatch({
      token: OURS,
      fetchImpl: feed(() => served),
      now: () => clock.at,
      reload: () => {},
    });

    await tick(clock, BUILD_POLL_MS);
    const answer: UpdateOffer = { kind: "tooOld", key: "answer:tooOld", verb: "reload", act: () => {} };
    announceUpdate(answer);

    served = OURS;
    await tick(clock, BUILD_POLL_MS);
    expect(currentUpdateOffer()).toBe(answer);
    stop();
  });
});
