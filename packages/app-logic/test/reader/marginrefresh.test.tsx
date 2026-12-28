/** @vitest-environment jsdom */
import type { EngineMessage } from "@ohmail/wire";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ReactNode } from "react";
import { EngineContext } from "../../src/engine/context.js";
import { SYNC_SETTLED } from "../../src/session/sync-scheduler.js";
import { useStoreLetter } from "../../src/reader/store-letter.js";

/**
 * An off-mirror letter after an unavailable store answer keeps its fallback row separate: the hook
 * re-looks-up and re-projects on every render, so a list that later restamps the letter (read state,
 * tags) is what the reader shows.
 */

type FetchOutcome = { state: string; message?: EngineMessage };

afterEach(cleanup);

function mount(outcome: FetchOutcome) {
  let resolveFetch: (out: FetchOutcome) => void = () => {};
  const counts = { fetches: 0 };
  const engine = {
    storePageRowById: () => undefined,
    storePageRow: (row: unknown) => row,
    messageIsGone: () => false,
    read: () => ({ list: () => [] }),
    fetchMessage: () => {
      counts.fetches += 1;
      return new Promise<FetchOutcome>((resolve) => {
        resolveFetch = resolve;
      });
    },
  };
  const binding = { engine, demo: false, serverDemo: false, sync: SYNC_SETTLED };
  const wrapper = ({ children }: { children: ReactNode }) => (
    <EngineContext.Provider value={binding}>{children}</EngineContext.Provider>
  );
  const first = { id: "a", unread: true, labels: [] } as EngineMessage;
  const { result, rerender } = renderHook(
    ({ verified }: { verified?: EngineMessage }) => useStoreLetter("a", true, verified),
    { wrapper, initialProps: { verified: first } },
  );
  const settle = async (out: FetchOutcome) => {
    await act(async () => {
      resolveFetch(out);
    });
  };
  const restamp = (next: EngineMessage) => {
    rerender({ verified: next });
  };
  return { result, counts, settle, restamp };
}

describe("a letter the store answers unavailable for", () => {
  it("shows the list's new read state and tags on later renders", async () => {
    const { result, counts, settle, restamp } = mount({ state: "unavailable" });
    await settle({ state: "unavailable" });
    expect(result.current).toEqual({
      state: "found",
      message: { id: "a", unread: true, labels: [] },
    });
    restamp({ id: "a", unread: false, labels: ["work"] } as EngineMessage);
    expect(result.current).toEqual({
      state: "found",
      message: { id: "a", unread: false, labels: ["work"] },
    });
    expect(counts.fetches).toBe(1);
  });

  it("stays missing when the store answers missing, however the list changes", async () => {
    const { result, counts, settle, restamp } = mount({ state: "missing" });
    await settle({ state: "missing" });
    restamp({ id: "a", unread: false, labels: ["work"] } as EngineMessage);
    expect(result.current.state).toBe("missing");
    expect(counts.fetches).toBe(1);
  });
});
