/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { usePull } from "../../src/mailboxes/first-run/use-pull.js";

const BASE = { mailboxId: "one", serverMessageCount: 1000, unreachable: false, importOver: false } as const;

let wallNow = 900_000;
let clockNow = 1_000;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** Spy both clocks independently; the wall clock is free to jump, the monotonic one is not. */
function start(): void {
  wallNow = 900_000;
  clockNow = 1_000;
  vi.spyOn(Date, "now").mockImplementation(() => wallNow);
  vi.spyOn(performance, "now").mockImplementation(() => clockNow);
}

it("a burst inside a clock corrected forward claims no rate and no estimate", () => {
  start();
  const { result, rerender } = renderHook((pulled: number) => usePull({ ...BASE, pulled }), {
    initialProps: 0,
  });

  wallNow += 120_000;
  clockNow += 1_000;
  rerender(100);
  expect(result.current.remaining).toBe(900);
  expect(result.current.rate).toBe(null);
  expect(result.current.etaMs).toBe(null);

  wallNow += 119_000;
  clockNow += 119_000;
  rerender(200);
  expect(result.current.rate).toBe(100);
  expect(result.current.etaMs).toBe(480_000);
});

it("a steady import still earns its rate from the monotonic clock alone", () => {
  start();
  const { result, rerender } = renderHook((pulled: number) => usePull({ ...BASE, pulled }), {
    initialProps: 0,
  });

  wallNow += 120_000;
  clockNow += 120_000;
  rerender(200);
  expect(result.current.rate).toBe(100);
  expect(result.current.etaMs).toBe(480_000);
});
