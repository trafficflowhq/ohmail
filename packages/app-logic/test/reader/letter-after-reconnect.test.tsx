/** @vitest-environment jsdom */
import type { EngineMessage } from "@ohmail/wire";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ReactNode } from "react";
import { EngineContext } from "../../src/engine/context.js";
import { SYNC_SETTLED } from "../../src/session/sync-scheduler.js";
import { useStoreLetter } from "../../src/reader/store-letter.js";

/** A wire-failed ask is re-asked on each completed drain, up to the shared cap; a server answer is not. */
type FetchOutcome = { state: string; message?: EngineMessage; errorClass?: string };
afterEach(cleanup);

const letter = { id: "a", unread: true, labels: [] } as EngineMessage;
const WIRE_DOWN: FetchOutcome = { state: "failed", errorClass: "network" };

function mount() {
  let drains = 0;
  const subscribers = new Set<() => void>();
  const counts = { fetches: 0 };
  const pending: ((out: FetchOutcome) => void)[] = [];
  const engine = {
    storePageRowById: () => undefined,
    storePageRow: (row: unknown) => row,
    messageIsGone: () => false,
    read: () => ({ list: () => [{ id: "other", unread: false, labels: [] }] }),
    fetchMessage: () => {
      counts.fetches += 1;
      return new Promise<FetchOutcome>((resolve) => {
        pending.push(resolve);
      });
    },
    drainsCompleted: () => drains,
    subscribe: (cb: () => void) => {
      subscribers.add(cb);
      return () => {
        subscribers.delete(cb);
      };
    },
  };
  const binding = { engine, demo: false, serverDemo: false, sync: SYNC_SETTLED };
  const wrapper = ({ children }: { children: ReactNode }) => (
    <EngineContext.Provider value={binding}>{children}</EngineContext.Provider>
  );
  const hook = renderHook(() => useStoreLetter("a", true), { wrapper });
  return {
    ...hook,
    counts,
    subscribers,
    settleLatest: async (out: FetchOutcome) => {
      await act(async () => {
        pending[pending.length - 1](out);
      });
    },
    completeDrain: async (n: number, answer?: FetchOutcome) => {
      await act(async () => {
        drains = n;
        [...subscribers].forEach((cb) => cb());
        if (answer !== undefined) pending[pending.length - 1](answer);
      });
    },
  };
}
describe("an older letter after the connection comes back", () => {
  it("asks again on the first completed drain and answers when the store recovers", async () => {
    const { result, counts, settleLatest, completeDrain } = mount();
    await settleLatest({ state: "failed", errorClass: "TypeError" });
    expect(result.current).toEqual({ state: "none" });
    await completeDrain(0);
    expect(counts.fetches).toBe(1);
    await completeDrain(1, { state: "ready", message: letter });
    expect(result.current).toEqual({ state: "found", message: letter });
    expect(counts.fetches).toBe(2);
    await completeDrain(2);
    expect(counts.fetches).toBe(2);
  });

  it("asks again per completed drain up to the cap, and unsubscribes at unmount", async () => {
    const { counts, subscribers, settleLatest, completeDrain, unmount } = mount();
    await settleLatest(WIRE_DOWN);
    await completeDrain(1, WIRE_DOWN);
    await completeDrain(2, WIRE_DOWN);
    await completeDrain(3, WIRE_DOWN);
    await completeDrain(4);
    await completeDrain(5);
    expect(counts.fetches).toBe(4);
    unmount();
    expect(subscribers.size).toBe(0);
  });

  it("leaves a server answer alone", async () => {
    const { result, counts, subscribers, settleLatest, completeDrain } = mount();
    await settleLatest({ state: "failed", errorClass: "Error 500" });
    expect(result.current).toEqual({ state: "none" });
    await completeDrain(1);
    expect(counts.fetches).toBe(1);
    expect(subscribers.size).toBe(0);
  });
});
