/** @vitest-environment jsdom */
/** Typing in a stream's field matches each newsletter once: one whole-list pass per draw, the halves sliced from it. */
import { act, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import type { FeedPartition } from "@ohmail/client-engine";
import {
  createQuickStore,
  letterMatches,
  QuickScope,
  quickTerms,
  useQuickLetters,
} from "../../src/lists/quick-find.js";
import { useQuickPartition } from "../../src/streams/live.js";

vi.mock("../../src/lists/quick-find.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/lists/quick-find.js")>();
  return { ...real, useQuickLetters: vi.fn(real.useQuickLetters) };
});
const spy = vi.mocked(useQuickLetters);
const fromOf = (id: string) => ({ address: `${id}@sender.example` });
const letter = (id: string, subject: string, snippet: string): EngineMessage =>
  ({ id, subject, snippet, from: fromOf(id), to: [], cc: [] }) as unknown as EngineMessage;
const idsOf = (rows: readonly EngineMessage[]): string[] => rows.map((m) => m.id);

function draw(place: "news" | "receipts", partition: FeedPartition) {
  const store = createQuickStore();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QuickScope.Provider, { value: store }, children);
  const passesPerRender: number[] = [];
  const view = renderHook(
    function useCounted() {
      const before = spy.mock.calls.length;
      const drawn = useQuickPartition(place, partition);
      passesPerRender.push(spy.mock.calls.length - before);
      return drawn;
    },
    { wrapper },
  );
  return { ...view, store, passesPerRender };
}

describe("a newsletter is matched once when the field is typed in", () => {
  it("draws one pass per render for both streams and slices the halves from it", () => {
    const lines = ["a", "b", "c", "d"].map((id) =>
      letter(id, "leaf", id === "a" || id === "d" ? "shopping" : "other"),
    );
    const waterline = { newestSeenId: "c" };
    const partition: FeedPartition = {
      waterline,
      fresh: [lines[0], lines[1]],
      seen: [lines[2], lines[3]],
      newCount: 2,
    };
    for (const place of ["news", "receipts"] as const) {
      const { result, store, passesPerRender } = draw(place, partition);
      expect(result.current).toBe(partition);
      spy.mockClear();
      passesPerRender.length = 0;
      act(() => store.setQuickWords(place, "shop"));
      expect(passesPerRender.every((passes) => passes === 1)).toBe(true);
      expect(spy.mock.calls.length).toBeGreaterThan(0);
      for (const call of spy.mock.calls) {
        expect(call[0]).toBe(place);
        expect(idsOf(call[1] as readonly EngineMessage[])).toEqual(["a", "b", "c", "d"]);
      }
      expect(idsOf(result.current.fresh)).toEqual(["a"]);
      expect(idsOf(result.current.seen)).toEqual(["d"]);
      expect(result.current.newCount).toBe(2);
      expect(result.current.waterline).toBe(waterline);
      expect([...store.quickHeld(place)].sort()).toEqual(["a", "b", "c", "d"]);
    }
  });

  it("keeps each half equal to that half filtered by the same words", () => {
    const lines = ["a", "b", "c", "d"].map((id) => letter(id, id === "a" ? "kiln" : "other", "note"));
    const partition: FeedPartition = {
      waterline: null,
      fresh: [lines[0], lines[1]],
      seen: [lines[2], lines[3]],
      newCount: 1,
    };
    const { result, store } = draw("receipts", partition);
    for (const query of ["kiln", "kil", "note"]) {
      act(() => store.setQuickWords("receipts", query));
      const terms = quickTerms(query);
      expect(idsOf(result.current.fresh)).toEqual(
        partition.fresh.filter((m) => letterMatches(m, terms)).map((m) => m.id),
      );
      expect(idsOf(result.current.seen)).toEqual(
        partition.seen.filter((m) => letterMatches(m, terms)).map((m) => m.id),
      );
    }
    act(() => store.setQuickWords("receipts", "kiln"));
    expect(idsOf(result.current.fresh)).toEqual(["a"]);
    expect(idsOf(result.current.seen)).toEqual([]);
  });
});
