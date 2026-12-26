/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import type { OhmailEngine } from "@ohmail/client-engine";
import { expect, it, vi } from "vitest";
import { NO_NARROWING } from "../../src/search/question.js";
import { useResultSlots } from "../../src/search/slots.js";

const archive = vi.hoisted(() => ({
  rows: [] as (readonly string[] | null)[],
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
      rowAt: (slot: number) => {
        const labels = archive.rows[slot];
        return labels == null ? null : { id: String(slot), labels };
      },
      atEnd: () => archive.atEnd,
      atBound: () => false,
    },
    available: true,
    askedText: { current: { text: "bill", filters: undefined } },
    passState: "ready",
    cause: null,
  }),
}));

function renderTagSearch() {
  return renderHook(() =>
    useResultSlots(
      { engine: { serverSearchAvailable: () => true } as OhmailEngine },
      "bill",
      "newest",
      [{ group: "tag", label: "Invoices", raw: "invoices" }],
      { narrowing: NO_NARROWING, isNarrowed: false } as Parameters<typeof useResultSlots>[4],
    ),
  );
}

it.each([
  { labels: ["invoices"], matches: 1 },
  { labels: [], matches: 0 },
])("counts $matches confirmed archive tag matches while a slot is unavailable", ({ labels, matches }) => {
  archive.rows = [labels, null];
  archive.atEnd = true;
  const { result, rerender } = renderTagSearch();

  expect(result.current.slotAt(0).kind).toBe(matches ? "hit" : "gone");
  expect(result.current.slotAt(1).kind).toBe("owed");
  expect(result.current.found).toBe(matches);
  expect(result.current.awaitingTagRows).toBe(true);
  expect(result.current.verdict.verdict).toMatchObject({
    kind: "matched",
    count: { kind: "atLeast", n: matches },
  });
  expect(result.current.verdict.nothingMatched).toBe(false);

  archive.rows[1] = [];
  rerender();
  expect(result.current.verdict.verdict).toMatchObject({
    kind: "matched",
    count: { kind: "exact", n: matches },
  });
  expect(result.current.verdict.nothingMatched).toBe(matches === 0);
  expect(result.current.awaitingTagRows).toBe(false);
});

it("keeps the empty archive verdict pending until owed rows arrive", () => {
  archive.rows = [[], null];
  archive.atEnd = false;
  const { result, rerender } = renderTagSearch();
  expect(result.current.verdict).toMatchObject({ nothingMatched: false, settledEmpty: false, bounded: null });

  archive.rows[1] = [];
  rerender();
  expect(result.current.verdict).toMatchObject({ nothingMatched: false, settledEmpty: false, bounded: 2 });
});
