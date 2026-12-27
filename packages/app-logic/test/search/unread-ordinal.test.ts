/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import type { OhmailEngine } from "@ohmail/client-engine";
import { expect, it, vi } from "vitest";
import { NO_NARROWING } from "../../src/search/question.js";
import { useResultSlots } from "../../src/search/slots.js";

const archive = vi.hoisted(() => ({
  rows: [] as ({ id: string; unread: boolean } | null)[],
  atEnd: true,
}));
vi.mock("../../src/search/local-pass.js", () => ({
  useLocalPass: () => ({ result: { items: [], similar: [] }, tookMs: 1 }),
  useDevicePaint: () => ({ shown: [], shownExact: [], similarOn: false }),
}));
vi.mock("../../src/search/store-pass.js", () => ({
  useStorePass: () => ({
    ready: { tier: "exact", total: archive.rows.length, totalExact: true, about: null },
    walker: {
      length: () => archive.rows.length,
      rowAt: (slot: number) => archive.rows[slot] ?? null,
      atEnd: () => archive.atEnd,
      atBound: () => false,
    },
    available: true,
    askedText: { current: { text: "", filters: undefined } },
    passState: "ready",
    cause: null,
  }),
}));

function renderUnreadSearch() {
  return renderHook(() =>
    useResultSlots({ engine: { serverSearchAvailable: () => true } as OhmailEngine }, "", "relevance", [], {
      narrowing: { ...NO_NARROWING, unread: true },
      isNarrowed: true,
    } as Parameters<typeof useResultSlots>[4]),
  );
}

function letters(): { id: string; unread: boolean }[] {
  return [
    { id: "a", unread: false },
    { id: "b", unread: true },
    { id: "c", unread: false },
    { id: "d", unread: true },
  ];
}

it("speaks the ranks of the unread letters after the read ones left the finished walk", () => {
  archive.rows = letters();
  archive.atEnd = true;
  const { result } = renderUnreadSearch();

  expect(result.current.length).toBe(4);
  expect(result.current.slotAt(0).kind).toBe("gone");
  expect(result.current.slotAt(2).kind).toBe("gone");
  expect(result.current.slotAt(1)).toMatchObject({ kind: "hit", spokenRank: 1 });
  expect(result.current.slotAt(3)).toMatchObject({ kind: "hit", spokenRank: 2 });
  expect(result.current.spokenSize).toBe(2);
});

it("holds the spoken places while a row is owed or the walk has not ended", () => {
  archive.rows = letters();
  archive.atEnd = true;
  const { result, rerender } = renderUnreadSearch();

  archive.rows[0] = null;
  rerender();
  expect(result.current.slotAt(0).kind).toBe("owed");
  expect(result.current.spokenSize).toBeUndefined();
  expect("spokenRank" in result.current.slotAt(1)).toBe(false);

  archive.rows[0] = { id: "a", unread: false };
  archive.atEnd = false;
  rerender();
  expect(result.current.spokenSize).toBeUndefined();
  expect("spokenRank" in result.current.slotAt(1)).toBe(false);
});
