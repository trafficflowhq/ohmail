// @vitest-environment jsdom
/** The keyboard cursor starts on the row that stands for the open conversation, not on the list's top. */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { OhmailEngine, SearchHit } from "@ohmail/client-engine";
import type { EngineMessage } from "@ohmail/wire";
import { useSearchList } from "../../src/search/search-list.js";
import type { SearchListInput } from "../../src/search/types.js";

const letter = (id: string, threadId: string): EngineMessage =>
  ({ id, threadId, folder: "INBOX", unread: false }) as unknown as EngineMessage;

const h = vi.hoisted(() => ({
  list: [] as EngineMessage[],
  steps: [] as Array<{ cursor: number; step: (direction: number) => void }>,
  more: vi.fn(),
  onOpen: vi.fn(),
}));
vi.mock("../../src/search/local-pass.js", () => ({
  useLocalPass: () => ({ result: { items: [], similar: [] }, tookMs: 1 }),
  useDevicePaint: () => ({ shown: [], shownExact: [], similarOn: false }),
}));
vi.mock("../../src/search/store-pass.js", () => ({
  useStorePass: () => ({
    ready: { tier: "exact", total: h.list.length, totalExact: true, about: null, grouped: true },
    walker: {
      length: () => h.list.length,
      rowAt: (slot: number) => h.list[slot] ?? null,
      atEnd: () => true,
      atBound: () => false,
      more: h.more,
    },
    rev: 0,
    available: true,
    askedText: { current: { text: "paper", filters: undefined } },
    passState: "ready",
    cause: null,
    retry: vi.fn(),
  }),
  useStoreWindow: () => ({ win: {}, want: () => {} }),
}));
vi.mock("../../src/search/facets.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/search/facets.js")>();
  return { ...real, useFacets: () => [] };
});
vi.mock("../../src/search/keys.js", () => ({
  useSearchKeys: (args: { cursor: number; step: (direction: number) => void }) => h.steps.push(args),
}));

const input = (openId: string, openResult: EngineMessage): SearchListInput => ({
  engine: { storePageRow: (m: EngineMessage) => m } as unknown as OhmailEngine,
  scope: false,
  searchBy: "words",
  query: "paper",
  onExit: "none",
  onQuery: vi.fn(),
  onOpen: h.onOpen,
  boxRef: { current: null },
  scrollerRef: { current: null },
  t: (key: string) => key,
  openId,
  openResult,
  walkPreview: true,
});
const open = (openId: string, openResult: EngineMessage) =>
  renderHook(() => useSearchList(input(openId, openResult)));
const step = (direction: number) => act(() => h.steps[h.steps.length - 1].step(direction));
const rows = () => {
  h.list = [letter("first-row", "thread-a"), letter("open-row", "thread-b"), letter("third-row", "thread-c")];
};
afterEach(() => {
  cleanup();
  h.list.length = 0;
  h.steps.length = 0;
  h.more.mockClear();
  h.onOpen.mockClear();
});

it("places the cursor on the row of the open letter's conversation and steps to the next one", () => {
  rows();
  const view = open("open-letter", letter("open-letter", "thread-b"));
  expect(view.result.current.cursor).toBe(1);
  expect(view.result.current.cursorId).toBe("open-row");
  step(1);
  expect((h.onOpen.mock.calls[0]?.[0] as SearchHit).message.id).toBe("third-row");
});

it("steps back to the row above when its own conversation's row is open", () => {
  rows();
  const view = open("open-row", letter("open-row", "thread-b"));
  expect(view.result.current.cursor).toBe(1);
  step(-1);
  expect((h.onOpen.mock.calls[0]?.[0] as SearchHit).message.id).toBe("first-row");
});
