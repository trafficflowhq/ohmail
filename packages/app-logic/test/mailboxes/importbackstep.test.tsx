/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { useLayoutEffect } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { usePull } from "../../src/mailboxes/first-run/use-pull.js";

const BASE = { mailboxId: "one", serverMessageCount: 1000, unreachable: false, importOver: false } as const;

let clockNow = 1_000;
const seen: { remaining: number | null; rate: number | null; etaMs: number | null }[] = [];

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  seen.length = 0;
});

function start(): void {
  clockNow = 1_000;
  vi.spyOn(performance, "now").mockImplementation(() => clockNow);
}

/** A recorder wrapper: every commit's estimate is written down for the checks below. */
function recorder(): (pulled: number) => ReturnType<typeof usePull> {
  return function Recorded(pulled: number) {
    const pull = usePull({ ...BASE, pulled });
    useLayoutEffect(() => {
      seen.push({ remaining: pull.remaining, rate: pull.rate, etaMs: pull.etaMs });
    });
    return pull;
  };
}

it("an ordinary increase keeps the settled rate and its estimate", () => {
  start();
  const { result, rerender } = renderHook(recorder(), { initialProps: 0 });

  clockNow += 120_000;
  rerender(200);
  expect(result.current.rate).toBe(100);
  expect(result.current.etaMs).toBe(480_000);
});

it("the old estimate is withdrawn at once when the pulled count drops", () => {
  start();
  const { rerender } = renderHook(recorder(), { initialProps: 0 });

  clockNow += 120_000;
  rerender(200);
  expect(seen.at(-1)?.rate).toBe(100);

  seen.length = 0;
  clockNow += 1_000;
  rerender(100);
  expect(seen.length).toBeGreaterThan(0);
  for (const commit of seen) {
    expect(commit.remaining).toBe(900);
    expect(commit.rate).toBe(null);
    expect(commit.etaMs).toBe(null);
  }
});
