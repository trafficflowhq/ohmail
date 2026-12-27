/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import type { OhmailEngine } from "@ohmail/client-engine";
import type { EngineMessage } from "@ohmail/wire";
import { expect, it, vi } from "vitest";
import { NO_NARROWING, type SearchNarrowing } from "../../src/search/question.js";
import { useResultSlots } from "../../src/search/slots.js";

// With no store and no header date, the day the mailbox recorded arrival decides the cutoff — the same
// reading the narrowing itself makes, so a hit it accepted never drops out of the list.

const CUTOFF = "2026-12-01T00:00:00Z";

const world = vi.hoisted(() => {
  const letter = (id: string, date: string | null, sortAt: string | null, arrivedAt: string | null) => ({
    id,
    folder: "INBOX",
    unread: false,
    date,
    sortAt,
    arrivedAt,
  });
  return {
    arrival: letter("arrival", null, null, "2026-11-01T00:00:00Z") as unknown as EngineMessage,
    atCutoff: letter(
      "edge",
      "2026-12-01T00:00:00Z",
      null,
      "2026-11-01T00:00:00Z",
    ) as unknown as EngineMessage,
  };
});

vi.mock("../../src/search/local-pass.js", async () => {
  const { narrowingMatch } = await import("../../src/search/narrowing.js");
  return {
    useLocalPass: () => ({ result: { items: [], indexing: false }, tookMs: 1 }),
    // The device's paint holds exactly the letters the narrowing itself accepts.
    useDevicePaint: (
      _result: unknown,
      _sort: unknown,
      _pressed: unknown,
      _storeReady: unknown,
      narrowing: SearchNarrowing,
    ) => {
      const matches = narrowingMatch(narrowing);
      const shown = [world.arrival, world.atCutoff]
        .filter((message) => matches(message))
        .map((message) => ({ message, score: 0, matches: [] }));
      return { shown, shownExact: shown, similarOn: false };
    },
  };
});

vi.mock("../../src/search/store-pass.js", () => ({
  useStorePass: () => ({
    ready: null,
    walker: { length: () => 0, rowAt: () => null, atEnd: () => true, atBound: () => false },
    available: false,
    askedText: { current: null },
    passState: "unavailable",
    cause: null,
  }),
}));

function render() {
  return renderHook(() =>
    useResultSlots(
      {
        engine: {
          storePageRow: (m: EngineMessage) => m,
          serverSearchAvailable: () => false,
        } as unknown as OhmailEngine,
        openId: null,
        openResult: null,
      },
      "fern",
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

it("keeps an arrival without a header date that came before the cutoff", () => {
  const { result } = render();
  expect(result.current.slotAt(0).kind).toBe("hit");
  expect(result.current.found).toBe(1);
});

it("leaves out a copy arriving at the cutoff and one dated at the cutoff itself", () => {
  const { result } = render();
  expect(result.current.present({ ...world.arrival, arrivedAt: CUTOFF })).toBeNull();
  expect(result.current.present(world.atCutoff)).toBeNull();
});
