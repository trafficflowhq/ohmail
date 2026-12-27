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
      "relevance",
      [{ group: "tag", label: "Invoices", raw: "invoices" }],
      { narrowing: NO_NARROWING, isNarrowed: false } as Parameters<typeof useResultSlots>[4],
    ),
  );
}

it("announces only matching letters when the finished tag search's places are spoken", () => {
  archive.rows = [[], ["invoices"], [], ["invoices"]];
  archive.atEnd = true;
  const { result } = renderTagSearch();

  expect(result.current.found).toBe(2);
  expect(result.current.slotAt(0).kind).toBe("gone");
  expect(result.current.slotAt(2).kind).toBe("gone");
  expect(result.current.slotAt(1)).toMatchObject({ kind: "hit", spokenRank: 1 });
  expect(result.current.slotAt(3)).toMatchObject({ kind: "hit", spokenRank: 2 });
});

it("holds the spoken places back while an archive row is still owed", () => {
  archive.rows = [[], ["invoices"], [], ["invoices"]];
  archive.atEnd = true;
  const { result, rerender } = renderTagSearch();

  archive.rows[0] = null;
  rerender();
  expect(result.current.slotAt(0).kind).toBe("owed");
  expect(result.current.awaitingTagRows).toBe(true);
  expect("spokenRank" in result.current.slotAt(1)).toBe(false);
});
