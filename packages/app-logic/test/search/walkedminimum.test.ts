/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import type { OhmailEngine } from "@ohmail/client-engine";
import { expect, it, vi } from "vitest";
import { NO_NARROWING } from "../../src/search/question.js";
import { useResultSlots } from "../../src/search/slots.js";

const archive = vi.hoisted(() => ({
  rows: [] as (readonly string[] | null)[],
  total: 2,
  atEnd: false,
}));
vi.mock("../../src/search/local-pass.js", () => ({
  useLocalPass: () => ({ result: { items: [], similar: [] }, tookMs: 1 }),
  useDevicePaint: () => ({ shown: [], shownExact: [], similarOn: false }),
}));
vi.mock("../../src/search/store-pass.js", () => ({
  useStorePass: () => ({
    ready: { tier: "exact", grouped: true, total: archive.total, totalExact: false, about: null },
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

function renderWalkedSearch() {
  return renderHook(() =>
    useResultSlots(
      { engine: { serverSearchAvailable: () => true } as OhmailEngine },
      "bill",
      "date_desc",
      [],
      { narrowing: NO_NARROWING, isNarrowed: false } as Parameters<typeof useResultSlots>[4],
    ),
  );
}

it("raises the count to the conversations already walked past a low lower bound", () => {
  archive.rows = [[], [], [], []];
  archive.total = 2;
  archive.atEnd = false;
  const { result } = renderWalkedSearch();

  expect(result.current.found).toBe(4);
  expect(result.current.verdict.verdict).toMatchObject({
    kind: "matched",
    count: { kind: "atLeast", n: 4 },
  });
});

it("keeps the raised count while a last row is owed, and follows a higher answer", () => {
  archive.rows = [[], [], [], null];
  archive.total = 2;
  archive.atEnd = false;
  const { result, rerender } = renderWalkedSearch();

  expect(result.current.verdict.verdict).toMatchObject({
    kind: "matched",
    count: { kind: "atLeast", n: 3 },
  });

  archive.total = 9;
  rerender();
  expect(result.current.verdict.verdict).toMatchObject({
    kind: "matched",
    count: { kind: "atLeast", n: 9 },
  });
});
