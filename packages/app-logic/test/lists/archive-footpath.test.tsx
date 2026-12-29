/** @vitest-environment jsdom */
/** A wire-failed older-page read is asked again on each completed drain, like the letter's is. */
import type { EngineMessage } from "@ohmail/wire";
import { messagesByDateDesc } from "@ohmail/client-engine";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useOlderDestination } from "../../src/lists/older-destination.js";

const { world, pageStore, listOlder } = vi.hoisted(() => ({
  world: { drains: 0, subscribers: new Set<() => void>() },
  pageStore: vi.fn(),
  listOlder: vi.fn(),
}));

const engine = {
  read: () => ({}),
  storeCoverage: () => ({ state: "partial", below: { date: EDGE, id: "edge" } }),
  storePagesAvailable: () => true,
  listOlderAvailable: () => true,
  storePageRow: (row: unknown) => row,
  pageStore,
  listOlder,
  drainsCompleted: () => world.drains,
  subscribe: (cb: () => void) => {
    world.subscribers.add(cb);
    return () => world.subscribers.delete(cb);
  },
};

vi.mock("../../src/engine/context.js", () => ({
  useEngine: () => engine,
  useDerivedVersion: () => 1,
  atStamp: <T,>(_stamp: number, value: T): T => value,
}));

vi.mock("@ohmail/client-engine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ohmail/client-engine")>();
  return { ...actual, messagesByDateDesc: vi.fn(() => []) };
});

/** A letter as the few fields the probe reads: an id, a date and a folder. */
const letter = (id: string, date: string) =>
  ({ id, date, folder: "ohmail/Receipts" }) as unknown as EngineMessage;

const EDGE = "2026-12-26T12:00:00.000Z";
const OLDER = "2026-12-20T12:00:00.000Z";

function mount(destination: "history" | "receipts") {
  vi.mocked(messagesByDateDesc).mockReturnValue([letter("edge", EDGE)]);
  return renderHook(() => useOlderDestination(destination, letter("edge", EDGE), new Set<string>()));
}

const drainOnce = async (n: number): Promise<void> => {
  await act(async () => {
    world.drains = n;
    [...world.subscribers].forEach((cb) => cb());
  });
};

beforeEach(() => {
  world.drains = 0;
  pageStore.mockReset();
  listOlder.mockReset();
});
afterEach(cleanup);

describe("an older page after the connection comes back", () => {
  it.each([
    ["history", pageStore, { state: "failed", errorClass: "TypeError" }],
    ["receipts", listOlder, { state: "failed", error: "offline", code: "network" }],
  ] as const)("%s finds the older letter once a drain completes", async (destination, call, failure) => {
    call
      .mockResolvedValueOnce(failure)
      .mockResolvedValueOnce({ state: "ready", items: [letter("older", OLDER)], nextCursor: null });
    const { result, unmount } = mount(destination);
    await act(async () => {});
    expect(result.current).toBe(false);
    await drainOnce(1);
    expect(result.current).toBe(true);
    expect(call).toHaveBeenCalledTimes(2);
    await drainOnce(2);
    expect(call).toHaveBeenCalledTimes(2);
    unmount();
  });

  it("keeps a ready but empty receipts page hidden after a drain", async () => {
    listOlder.mockResolvedValue({ state: "ready", items: [], nextCursor: null });
    const { result, unmount } = mount("receipts");
    await act(async () => {});
    expect(result.current).toBe(false);
    await drainOnce(1);
    expect(listOlder).toHaveBeenCalledTimes(1);
    expect(result.current).toBe(false);
    unmount();
  });
});
