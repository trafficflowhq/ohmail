/** @vitest-environment jsdom */
/**
 * A letter dated at the epoch is a real store position, not an absence: a local letter one second earlier must still
 * open the way to History.
 */
import type { EngineMessage } from "@ohmail/wire";
import { messagesByDateDesc } from "@ohmail/client-engine";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useOlderDestination } from "../../src/lists/older-destination.js";

const { engine } = vi.hoisted(() => ({ engine: { read: () => ({}) } }));

vi.mock("../../src/engine/context.js", () => ({
  useEngine: () => engine,
  useDerivedVersion: () => 1,
  atStamp: <T,>(_stamp: number, value: T): T => value,
}));

vi.mock("@ohmail/client-engine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ohmail/client-engine")>();
  return { ...actual, messagesByDateDesc: vi.fn(() => []) };
});

/** A letter as the few fields the cutoff reads: an id and a date. */
const letter = (id: string, date: string) => ({ id, date }) as unknown as EngineMessage;

const EPOCH = new Date(0).toISOString();

beforeEach(() => {
  vi.mocked(messagesByDateDesc).mockReturnValue([]);
});
afterEach(cleanup);

describe("the epoch boundary of History", () => {
  it("opens for a local letter one second before the epoch-dated oldest", () => {
    const edge = letter("edge", EPOCH);
    const past = letter("past", new Date(-1000).toISOString());
    vi.mocked(messagesByDateDesc).mockReturnValue([edge, past]);
    const { result, unmount } = renderHook(() => useOlderDestination("history", edge, new Set()));
    expect(result.current).toBe(true);
    unmount();
  });

  it("stays hidden when the oldest row is tied at exactly the epoch", () => {
    const edge = letter("edge", EPOCH);
    const tied = letter("tied", EPOCH);
    vi.mocked(messagesByDateDesc).mockReturnValue([edge, tied]);
    const { result, unmount } = renderHook(() => useOlderDestination("history", edge, new Set()));
    expect(result.current).toBe(false);
    unmount();
  });
});
