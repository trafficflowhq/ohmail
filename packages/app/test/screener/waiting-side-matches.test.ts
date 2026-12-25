/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { ScreenerState } from "@ohmail/app-logic/screener";
import { useScreenedSearch } from "../../src/screener/list/Find.js";

vi.mock("@ohmail/app-logic/lists/quick-find", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ohmail/app-logic/lists/quick-find")>();
  return { ...actual, useQuickState: () => ({ words: "Oak", widened: false }) };
});

vi.mock("../../src/screener/contract.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/screener/contract.js")>();
  const { NONE } = await import("../../src/host/index.js");
  const fixture: Partial<ScreenerState> = {
    waiting: [],
    waitingCount: 0,
    spamAllCount: 0,
    suggestedCount: 0,
    screenedOut: [],
    spam: [],
    isExiting: () => false,
    decided: [
      {
        sender: {
          id: "oak-one",
          segment: "waiting",
          from: { name: "Oak", address: "oak@example.invalid" },
          held: [],
        },
        decision: { subject: "oak@example.invalid", scope: "sender", decidedAt: "", holder: null },
      },
    ],
    failedAtGate: [
      { id: "failed-one", from: { name: "Pine", address: "pine@example.invalid" }, subject: "Oak and Birch" },
    ],
  };
  const model = fixture as ScreenerState;
  return {
    ...actual,
    useScreener: () => model,
    useScreenerBeside: () => ({ junk: NONE }),
  };
});

it("links the waiting section's pending senders and failed checks from the screened section", () => {
  const { result } = renderHook(() => useScreenedSearch("screened"));
  expect(result.current.beside).toEqual([{ segment: "waiting", count: 2 }]);
});

it("counts both a pending sender and a failed check in the waiting section's matches", () => {
  const { result } = renderHook(() => useScreenedSearch("waiting"));
  expect(result.current.matched).toBe(2);
});

it("keeps the waiting section's own counts to the senders still waiting", () => {
  const { result } = renderHook(() => useScreenedSearch("waiting"));
  expect(result.current.model.waitingCount).toBe(0);
  expect(result.current.model.spamAllCount).toBe(0);
  expect(result.current.model.suggestedCount).toBe(0);
});
