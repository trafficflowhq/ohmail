/** @vitest-environment jsdom */
/**
 * A dismissed refusal stays dismissed: after clearing a search and typing the same word
 * again, the cached row must come back WITHOUT the refusal warning. A refusal of another
 * id on another term still stands.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { JunkItemWire, JunkSearchWire } from "../../src/screener/junk-answers.js";
import { useJunkWindow, type JunkWire } from "../../src/screener/junk-window.js";

afterEach(cleanup);

const refusal = (uid: number, rescueId: string): JunkItemWire => ({
  mailboxId: "one",
  uid,
  uidValidity: "1",
  subject: "Train tickets",
  from: { name: null, address: "sender@example.org" },
  date: null,
  messageIdHeader: null,
  seen: false,
  origin: "provider",
  rescue: "refused",
  rescueId,
});

const pageOf = (...items: JunkItemWire[]): JunkSearchWire => ({
  items,
  mailboxes: [],
  truncated: false,
  nextCursor: null,
});

function mount(termRows: Record<string, JunkItemWire[]>) {
  const wire: JunkWire = {
    list: vi.fn(),
    body: vi.fn(),
    rescue: vi.fn(),
    dismissRescue: vi.fn(() => Promise.resolve()),
    search: vi.fn((q: string): Promise<JunkSearchWire> => Promise.resolve(pageOf(...(termRows[q] ?? [])))),
    sweepPreview: vi.fn(),
    sweepRequest: vi.fn(),
    isGone: () => false,
    codeOf: () => null,
  };
  const { result } = renderHook(() => useJunkWindow(false, vi.fn(), wire, (key) => key));
  return { result, wire };
}

it("a dismissed refusal stays gone when the cleared search is retyped, and another refusal stands", async () => {
  const { result, wire } = mount({ train: [refusal(24, "r1")], tickets: [refusal(24, "r2")] });
  act(() => result.current.search.setQuery("train"));
  act(() => result.current.search.searchServer());
  await act(async () => {});
  const shown = result.current.visible[0];
  expect(shown).toMatchObject({ rescue: "refused", rescueId: "r1" });

  act(() => result.current.dismissRescue(shown));
  await act(async () => {});

  act(() => result.current.search.setQuery(""));
  act(() => result.current.search.setQuery("train"));
  expect(wire.search).toHaveBeenCalledTimes(1);
  const [retyped] = result.current.visible;
  expect(retyped).not.toHaveProperty("rescue");
  expect(retyped).not.toHaveProperty("rescueId");
  expect(retyped).toMatchObject({ uid: 24, subject: "Train tickets" });
  expect(result.current.search.hits).toEqual(result.current.visible);

  // A second term brings its own refusal, with its own id: the warning must stand there.
  act(() => result.current.search.setQuery("tickets"));
  act(() => result.current.search.searchServer());
  await act(async () => {});
  expect(result.current.visible[0]).toMatchObject({ rescue: "refused", rescueId: "r2" });
  expect(wire.search).toHaveBeenCalledTimes(2);
});
