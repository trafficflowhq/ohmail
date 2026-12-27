/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { createQuickStore, QuickScope } from "../../src/lists/quick-find.js";
import { usePiles, type PilesInput } from "../../src/piles/use-piles.js";

vi.mock("../../src/place-list/place-list.js", () => ({ usePlaceList: () => ({}) }));
vi.mock("../../src/piles/reply-run.js", () => ({ useReplyRun: () => ({}) }));

afterEach(cleanup);

const newer = { id: "b", to: [], cc: [], subject: "Meeting", snippet: "Agenda" } as unknown as EngineMessage;
const older = { id: "a", to: [], cc: [], subject: "Meeting", snippet: "Orchard" } as unknown as EngineMessage;
const messageOf = (id: string): EngineMessage | null => (id === "b" ? newer : id === "a" ? older : null);

/** A parked pile with one row for the pair, its quick words set before the first render. */
const renderParked = (words: string, memberIds?: string[]) => {
  const store = createQuickStore();
  store.setQuickWords("parked", words);
  const input = {
    pile: "parked",
    piles: {
      replyLater: [],
      resurface: [],
      setAside: [{ messageId: "b", title: "Meeting", ...(memberIds ? { memberIds } : {}) }],
    },
    messageOf,
    settled: true,
    owed: false,
    openId: null,
    open: () => undefined,
    onAction: () => undefined,
    markSeen: () => undefined,
    write: () => undefined,
    stamp: (iso: string) => iso,
    now: new Date(0),
    walk: {},
    arrival: "rest",
  } as unknown as PilesInput;
  const { result } = renderHook(() => usePiles(input), {
    wrapper: ({ children }: { children: ReactNode }) =>
      createElement(QuickScope.Provider, { value: store }, children),
  });
  return { result, store };
};

describe("a parked conversation is found by an earlier letter's preview", () => {
  it("an earlier letter's words bring the row back, and both letters stay held", () => {
    const { result, store } = renderParked("orchard", ["b", "a"]);
    expect(result.current.rows.map((row) => row.key)).toEqual(["b"]);
    expect(result.current.rows[0]?.message).toBe(newer);
    expect(store.quickHeld("parked")).toEqual(new Set(["b", "a"]));
  });

  it("two words need one letter that carries both", () => {
    const { result } = renderParked("agenda orchard", ["b", "a"]);
    expect(result.current.rows).toEqual([]);
  });

  it("without member ids the row answers its own letter's words", () => {
    const { result } = renderParked("meeting", undefined);
    expect(result.current.rows.map((row) => row.key)).toEqual(["b"]);
    expect(result.current.rows[0]?.message).toBe(newer);
  });
});
