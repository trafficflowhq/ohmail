/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import type { OhmailEngine } from "@ohmail/client-engine";
import { expect, it, vi } from "vitest";
import { NO_NARROWING } from "../../src/search/question.js";
import { useResultSlots } from "../../src/search/slots.js";

const archive = vi.hoisted(() => ({
  rows: [] as ({ id: string; unread: boolean } | null)[],
  total: 0,
  atEnd: true,
  texts: [] as string[],
}));
vi.mock("../../src/search/local-pass.js", () => ({
  useLocalPass: (_engine: unknown, text: string) => {
    archive.texts.push(text);
    return { result: { items: [], similar: [] }, tookMs: 1 };
  },
  useDevicePaint: () => ({ shown: [], shownExact: [], similarOn: false }),
}));
vi.mock("../../src/search/store-pass.js", () => ({
  useStorePass: (_engine: unknown, text: string) => {
    archive.texts.push(text);
    return {
      ready: { tier: "exact", grouped: true, total: archive.total, totalExact: true, about: null },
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
    };
  },
}));

function renderUnreadSearch() {
  return renderHook(() =>
    useResultSlots({ engine: { serverSearchAvailable: () => true } as OhmailEngine }, "", "date_desc", [], {
      narrowing: { ...NO_NARROWING, unread: true },
      isNarrowed: true,
    } as Parameters<typeof useResultSlots>[4]),
  );
}

function rows(): { id: string; unread: boolean }[] {
  return [
    { id: "a", unread: false },
    { id: "b", unread: true },
  ];
}

it("keeps the last unread hit when the exact summary already excluded the read letter", () => {
  archive.rows = rows();
  archive.total = 1;
  archive.atEnd = true;
  const { result } = renderUnreadSearch();

  expect(archive.texts).toEqual(["", ""]);
  expect(result.current.slotAt(0).kind).toBe("gone");
  expect(result.current.slotAt(1)).toMatchObject({ kind: "hit" });
  expect(result.current.found).toBe(1);
  expect(result.current.verdict.verdict.count).toMatchObject({ kind: "exact", n: 1 });
  expect(result.current.verdict.nothingMatched).toBe(false);
});

it("holds the lower bound while the walk has not ended, then trusts the summary again", () => {
  archive.rows = rows();
  archive.total = 1;
  archive.atEnd = false;
  const { result, rerender } = renderUnreadSearch();

  expect(result.current.verdict.verdict.count).toMatchObject({ kind: "atLeast", n: 1 });

  archive.total = 4;
  rerender();
  expect(result.current.verdict.verdict.count).toMatchObject({ kind: "exact", n: 3 });
});
