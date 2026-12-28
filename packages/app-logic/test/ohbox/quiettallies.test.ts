/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useThreadFacts } from "../../src/ohbox/live-mirror.js";

/** Mutable derived version; the engine and reader stay the same objects on every render. */
const harness = vi.hoisted(() => {
  const state = { derived: 1 };
  const reader = { list: () => [] as unknown[] };
  const engine = { read: () => reader };
  const sizeSpy = vi.fn(() => new Map<string, { count: number }>());
  return { state, reader, engine, sizeSpy };
});

vi.mock("../../src/engine/context.js", () => ({
  useEngine: () => harness.engine,
  useDerivedVersion: () => harness.state.derived,
  atStamp: <T>(_stamp: number, value: T): T => value,
}));

vi.mock("../../src/reading/presented-mirror.js", () => ({ usePresented: () => harness.reader }));

vi.mock("@ohmail/client-engine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ohmail/client-engine")>();
  return {
    ...actual,
    threadParticipantsIndex: () => new Map(),
    threadSizeIndex: () => harness.sizeSpy(),
    threadMarksIndex: () => new Map([["t", ["read", "unread"]]]),
  };
});

afterEach(() => {
  cleanup();
  harness.state.derived = 1;
  harness.sizeSpy.mockClear();
});

describe("thread facts leave the size tally to the engine", () => {
  it("never calls the size index, even when the derived version moves", () => {
    const { rerender } = renderHook(() => useThreadFacts());
    harness.state.derived = 2;
    rerender();
    expect(harness.sizeSpy).not.toHaveBeenCalled();
  });

  it("keeps the marks of a thread and hands back the presented reader", () => {
    const { result } = renderHook(() => useThreadFacts());
    expect(result.current.threadMarksOf?.("t")).toEqual(["read", "unread"]);
    expect(result.current.conversationReader).toBe(harness.reader);
  });
});
