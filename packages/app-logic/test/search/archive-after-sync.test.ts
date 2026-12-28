/** @vitest-environment jsdom */
/** A whole-mailbox pass the wire failed is asked again when a sync drain completes. */
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";

const spies = vi.hoisted(() => ({
  start: vi.fn(),
  state: { cause: null as string | null, drains: 0 },
}));

vi.mock("@ohmail/client-engine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ohmail/client-engine")>();
  class FakeWalker {
    readonly listeners = new Set<() => void>();
    readonly subscribe = (cb: () => void) => {
      this.listeners.add(cb);
      return () => this.listeners.delete(cb);
    };
    readonly revision = (): number => 0;
    readonly question = (): number => 0;
    readonly info = () => null;
    readonly failureCause = () => spies.state.cause;
    readonly state = (): "unanswered" => "unanswered";
    readonly start = spies.start;
    readonly stop = () => {};
    readonly clear = () => {};
    readonly painted = () => {};
  }
  return {
    ...actual,
    StoreSearchWalker: FakeWalker,
    searchConversationKeyOf: (message: { id: string }) => message.id,
  };
});

vi.mock("../../src/session/session-truth.js", () => ({
  useSessionDead: () => false,
  probeSessionNow: () => {},
  sessionIsDead: () => false,
  subscribeSessionRevival: () => () => {},
}));

import { useStorePass } from "../../src/search/store-pass.js";

type Engine = Parameters<typeof useStorePass>[0];

function fixture(cause: string): { engine: Engine; listeners: Set<() => void> } {
  spies.start.mockClear();
  spies.state.cause = cause;
  spies.state.drains = 0;
  const listeners = new Set<() => void>();
  const engine = {
    serverSearchAvailable: () => true,
    drainsCompleted: () => spies.state.drains,
    subscribe: (cb: () => void) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  } as unknown as Engine;
  return { engine, listeners };
}

const emit = (listeners: Set<() => void>): void =>
  act(() => {
    for (const cb of [...listeners]) cb();
  });

it("asks the wire-failed pass again once a drain completes, and not again on the same count", () => {
  const { engine, listeners } = fixture("network");
  const view = renderHook(() => useStorePass(engine, "train", "date_desc", undefined, null, false));
  expect(spies.start).toHaveBeenCalledTimes(1);

  spies.state.drains = 1;
  emit(listeners);
  const ask = spies.start.mock.calls[1];
  expect(ask?.[0]).toEqual({ query: "train", sort: "date_desc" });
  expect(ask?.slice(2)).toEqual([0, 0]);
  expect(spies.start).toHaveBeenCalledTimes(2);

  emit(listeners);
  expect(spies.start).toHaveBeenCalledTimes(2);

  view.unmount();
  expect(listeners.size).toBe(0);
});

it("does not re-ask on a drain when the refusal is an answer of its own", () => {
  const { engine, listeners } = fixture("MutationRejectedError 503 internal");
  const view = renderHook(() => useStorePass(engine, "train", "date_desc", undefined, null, false));
  expect(spies.start).toHaveBeenCalledTimes(1);

  spies.state.drains = 1;
  emit(listeners);
  expect(spies.start).toHaveBeenCalledTimes(1);

  view.unmount();
  expect(listeners.size).toBe(0);
});
