/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { usePull } from "../../src/mailboxes/first-run/use-pull.js";

const STEP_MS = 120_000;
const STEPS = 32;

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** The plan's own draw stream: from a seed, one unsigned step at a time. */
function drawer(seed: number) {
  let s = seed;
  return (n: number) => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return Math.floor((s / 4294967296) * n);
  };
}

function walk(seed: number): void {
  vi.useFakeTimers({ now: 0 });
  /* The estimate counts time that passed, on the clock no correction moves: here the same as the faked one. */
  vi.spyOn(performance, "now").mockImplementation(() => Date.now());
  const draw = drawer(seed);
  const fail = (step: number, what: string, expected: unknown, actual: unknown): never => {
    throw new Error(
      `seed ${seed}, step ${step}: ${what} — expected ${String(expected)}, got ${String(actual)}`,
    );
  };
  const isSame = (step: number, what: string, expected: unknown, actual: unknown): void => {
    if (actual !== expected) fail(step, what, expected, actual);
  };
  const isNear = (step: number, what: string, expected: number, actual: number | null): void => {
    if (actual === null || Math.abs(actual - expected) > 1e-6 * Math.max(1, Math.abs(expected))) {
      fail(step, what, expected, actual);
    }
  };

  let pulled = 0;
  let total = 10_000;
  let totalUnknown = false;
  let unreachable = false;
  let importOver = false;
  const base = () => ({
    mailboxId: "walk-one",
    pulled,
    serverMessageCount: totalUnknown ? undefined : total,
    unreachable,
    importOver,
  });
  const { result, rerender } = renderHook(usePull, { initialProps: base() });

  const actions = ["outage", "totals grow", "total unknown"] as const;
  for (let step = 0; step < STEPS; step += 1) {
    act(() => {
      vi.advanceTimersByTime(STEP_MS);
    });
    const before = pulled;
    pulled += 2 + draw(9);
    const delta = pulled - before;
    rerender(base());

    // The live estimate before any disruption: the gap and the rate this window earned.
    isSame(step, "remaining", total - pulled, result.current.remaining);
    isNear(step, "rate", delta / 2, result.current.rate);
    isNear(step, "etaMs", ((total - pulled) * 120_000) / delta, result.current.etaMs);
    isSame(step, "reconnecting", false, result.current.reconnecting);

    const action = (step < actions.length ? actions[step] : actions[draw(actions.length)]) ?? "outage";
    if (action === "outage") {
      unreachable = true;
      rerender(base());
      isSame(step, "rate is withdrawn", null, result.current.rate);
      isSame(step, "eta is withdrawn", null, result.current.etaMs);
      isSame(step, "remaining stays", total - pulled, result.current.remaining);
      isSame(step, "reconnecting", true, result.current.reconnecting);
      unreachable = false;
    } else if (action === "totals grow") {
      total += 100;
      rerender(base());
      isSame(step, "rate is withdrawn", null, result.current.rate);
      isSame(step, "eta is withdrawn", null, result.current.etaMs);
      isSame(step, "remaining grows", total - pulled, result.current.remaining);
      isSame(step, "reconnecting", false, result.current.reconnecting);
    } else {
      totalUnknown = true;
      rerender(base());
      isSame(step, "rate is withdrawn", null, result.current.rate);
      isSame(step, "eta is withdrawn", null, result.current.etaMs);
      isSame(step, "remaining is unknown", null, result.current.remaining);
      isSame(step, "reconnecting", false, result.current.reconnecting);
      totalUnknown = false;
    }

    // Recovery at the same instant: a comparable two-minute sample starts fresh from here.
    rerender(base());
    isSame(step, "rate after recovery", null, result.current.rate);
    isSame(step, "eta after recovery", null, result.current.etaMs);
    isSame(step, "remaining after recovery", total - pulled, result.current.remaining);
    isSame(step, "reconnecting after recovery", false, result.current.reconnecting);
  }

  // The end of the import: no estimate is worked out any more, whatever the total says.
  importOver = true;
  rerender(base());
  isSame(0, "remaining at the end", null, result.current.remaining);
  isSame(0, "eta at the end", null, result.current.etaMs);
  isSame(0, "reconnecting at the end", false, result.current.reconnecting);
  cleanup();
  expect(vi.getTimerCount(), "no estimate timer left after unmount").toBe(0);
}

it("the first import's estimate walks through outages and new folder totals (seed 42)", () => {
  walk(42);
});

it("the first import's estimate walks through outages and new folder totals (seed 43)", () => {
  walk(43);
});
