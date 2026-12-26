/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import type { OhmailEngine, SearchHit } from "@ohmail/client-engine";
import type { EngineMessage } from "@ohmail/wire";
import { expect, it, vi } from "vitest";
import { NO_NARROWING } from "../../src/search/question.js";
import { useResultSlots } from "../../src/search/slots.js";

// The cutoff reads the shown date — the header while it is at or before the sort instant, else that —
// so a missing or future header keeps its place when the sort instant is older.

const letter = (id: string, date: string | null, sortAt: string): EngineMessage =>
  ({
    id,
    threadId: null,
    folder: "INBOX",
    unread: false,
    date,
    sortAt,
    subject: "Fernquell",
    from: { name: null, address: "a@b.example" },
    labels: [],
  }) as unknown as EngineMessage;

const state = vi.hoisted(() => ({
  result: null as { items: SearchHit[]; similar: SearchHit[]; indexing: boolean } | null,
  paint: { shown: [] as SearchHit[], shownExact: [] as SearchHit[], similarOn: false },
  ready: null as null | { tier: string; total: number; totalExact: boolean; about: null; grouped: true },
  rows: [] as EngineMessage[],
}));

vi.mock("../../src/search/local-pass.js", () => ({
  useLocalPass: () => ({ result: state.result, tookMs: 1 }),
  useDevicePaint: () => state.paint,
}));
vi.mock("../../src/search/store-pass.js", () => ({
  useStorePass: () => ({
    ready: state.ready,
    walker: {
      length: () => state.rows.length,
      rowAt: (slot: number) => state.rows[slot] ?? null,
      atEnd: () => true,
      atBound: () => false,
    },
    available: true,
    askedText: { current: { text: "fernquell", filters: undefined } },
    passState: "ready",
    cause: null,
  }),
}));

const NOVEMBER = "2026-11-01T00:00:00Z";
const CUTOFF = "2026-12-01T00:00:00Z";

function render() {
  return renderHook(() =>
    useResultSlots(
      {
        engine: {
          storePageRow: (m: EngineMessage) => m,
          serverSearchAvailable: () => true,
        } as unknown as OhmailEngine,
        openId: null,
        openResult: null,
      },
      "fernquell",
      "date_desc",
      [],
      {
        narrowing: { ...NO_NARROWING, before: CUTOFF },
        isNarrowed: true,
        storeFilters: undefined,
      } as Parameters<typeof useResultSlots>[4],
    ),
  );
}

it("a missing or future header keeps its slot when the sort instant is older than the cutoff", () => {
  state.rows = [
    letter("first", null, NOVEMBER),
    letter("second", "2030-01-01T00:00:00Z", NOVEMBER),
    letter("third", NOVEMBER, NOVEMBER),
    letter("fourth", CUTOFF, CUTOFF),
  ];
  state.result = null;
  state.paint = { shown: [], shownExact: [], similarOn: false };
  state.ready = { tier: "exact", total: 4, totalExact: true, about: null, grouped: true };
  const { result } = render();

  // The three older sort instants stay hits: the header (missing or future) is not what the cutoff reads.
  for (let i = 0; i < 3; i++) {
    expect(result.current.slotAt(i).kind).toBe("hit");
  }
  expect(result.current.found).toBe(3);

  // The letter shown at the cutoff itself is gone: the cutoff excludes it.
  expect(result.current.slotAt(3).kind).toBe("gone");
});
