/**
 * WHAT THE SAMPLE WINDOW DOES WHEN THE CLOCK MOVES BACK — the first import estimate must survive a
 * machine whose time jumps: a stale future sample must not keep heading the window and hide the
 * rate. One observation of a clock reset is a fresh window; same-instant replacement and the
 * inclusive rolling window stay as they are, and folding never mutates the array it was given.
 */
import { describe, expect, it } from "vitest";
import {
  pullEtaMs,
  pullRate,
  pullRemaining,
  pullSampleStep,
  type PullSample,
} from "@ohmail/app-logic/mailboxes/first-run/pull-rate";

describe("a clock that moved back starts a fresh sample window", () => {
  it("drops the stale future sample and still yields the rate", () => {
    // The probe observation: counts one, two, six at sixty seconds past the start, then at zero,
    // then at two minutes — the clock went back between the first and the second reading.
    const first = pullSampleStep([], 1, 600_000);
    const second = pullSampleStep(first, 2, 0);
    const third = pullSampleStep(second, 6, 120_000);
    expect(third.map((s) => s.at)).toEqual([0, 120_000]);
    expect(pullRate(third)).toBe(2);
    expect(pullEtaMs(pullRemaining(10, 6), pullRate(third))).toBe(120_000);
  });

  it("never mutates the array handed to it", () => {
    const prev: PullSample[] = [{ at: 600_000, count: 1 }];
    const before = prev.slice();
    pullSampleStep(prev, 2, 0);
    expect(prev).toEqual(before);
  });
});

describe("reset and replacement keep the window's own rules", () => {
  it("a clock reset leaves only the newest sample, and it still follows the span and window rules", () => {
    let samples = pullSampleStep([], 1, 0);
    samples = pullSampleStep(samples, 2, 100_000);
    samples = pullSampleStep(samples, 3, 50_000);
    expect(samples).toEqual([{ at: 50_000, count: 3 }]);

    // Same-instant replacement: a second read in the same millisecond collapses into one sample.
    samples = pullSampleStep(samples, 4, 50_000);
    expect(samples).toEqual([{ at: 50_000, count: 4 }]);

    // Just under the minimum span: still no rate.
    expect(pullRate(pullSampleStep(samples, 5, 169_999))).toBeNull();

    // Exactly the window: the old sample is still kept (the window is inclusive), so the rate can
    // be measured against it once the span passes the minimum.
    const atWindowEdge = pullSampleStep(samples, 9, 350_000);
    expect(atWindowEdge.map((s) => s.at)).toEqual([50_000, 350_000]);
    expect(pullRate(atWindowEdge)).toBe(1);
  });
});
