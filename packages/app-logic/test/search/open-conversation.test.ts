/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import type { OhmailEngine } from "@ohmail/client-engine";
import type { EngineMessage } from "@ohmail/wire";
import { expect, it, vi } from "vitest";
import { NO_NARROWING } from "../../src/search/question.js";
import { useResultSlots } from "../../src/search/slots.js";

/**
 * A ROW STANDS FOR ITS CONVERSATION WHICHEVER OF ITS LETTERS IS OPEN: the reader opened at the matching letter and
 * stepped to another of the same conversation still shows a row of this list, so the open letter matches the
 * question and the list does not take it for one outside its rows.
 */
const letter = (id: string, threadId: string | null): EngineMessage =>
  ({
    id,
    threadId,
    folder: "INBOX",
    unread: false,
    date: null,
    subject: "Fernquell",
    from: { name: null, address: "a@b.example" },
    labels: [],
  }) as unknown as EngineMessage;

const archive = vi.hoisted(() => ({ rows: [] as EngineMessage[] }));
vi.mock("../../src/search/local-pass.js", () => ({
  useLocalPass: () => ({ result: { items: [], similar: [] }, tookMs: 1 }),
  useDevicePaint: () => ({ shown: [], shownExact: [], similarOn: false }),
}));
vi.mock("../../src/search/store-pass.js", () => ({
  useStorePass: () => ({
    ready: { tier: "exact", total: archive.rows.length, totalExact: true, about: null, grouped: true },
    walker: {
      length: () => archive.rows.length,
      rowAt: (slot: number) => archive.rows[slot] ?? null,
      atEnd: () => true,
      atBound: () => false,
    },
    available: true,
    askedText: { current: { text: "fernquell", filters: undefined } },
    passState: "ready",
    cause: null,
  }),
}));

function render(openId: string, openResult: EngineMessage) {
  return renderHook(() =>
    useResultSlots(
      { engine: { storePageRow: (m: EngineMessage) => m } as unknown as OhmailEngine, openId, openResult },
      "fernquell",
      "date_desc",
      [],
      { narrowing: NO_NARROWING, isNarrowed: false, storeFilters: undefined } as Parameters<
        typeof useResultSlots
      >[4],
    ),
  );
}

it("the open letter matches where its conversation has a row, by another letter of it", () => {
  archive.rows = [letter("row-a", "thread-a"), letter("row-b", null)];
  expect(render("other-a", letter("other-a", "thread-a")).result.current.openMatches).toBe(true);
  expect(render("other-c", letter("other-c", "thread-c")).result.current.openMatches).toBe(false);
});
