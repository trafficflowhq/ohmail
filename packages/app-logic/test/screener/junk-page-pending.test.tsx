/** @vitest-environment jsdom */
/**
 * Returning to a term whose ask is still in flight must show `searching` — the cached first page
 * stays on screen, and "Show older" is not offered while the second page has not answered.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { JunkSearchWire } from "../../src/screener/junk-answers.js";
import { useJunkWindow, type JunkWire } from "../../src/screener/junk-window.js";

afterEach(cleanup);

const answer = (nextCursor: string | null): JunkSearchWire => ({
  items: [],
  mailboxes: [],
  truncated: false,
  nextCursor,
});

/** Every ask holds on a promise the test resolves by hand, so a page can stay in flight. */
function mount() {
  const calls: Array<[string, string | undefined]> = [];
  let release: ((page: JunkSearchWire) => void) | undefined;
  const search = vi.fn((q: string, cursor?: string): Promise<JunkSearchWire> => {
    calls.push([q, cursor]);
    return new Promise<JunkSearchWire>((resolve) => {
      release = resolve;
    });
  });
  const wire: JunkWire = {
    list: vi.fn(),
    body: vi.fn(),
    rescue: vi.fn(),
    dismissRescue: vi.fn(),
    search,
    sweepPreview: vi.fn(),
    sweepRequest: vi.fn(),
    isGone: () => false,
    codeOf: () => null,
  };
  const { result } = renderHook(() => useJunkWindow(false, vi.fn(), wire, (key) => key));
  return { result, calls, resolve: (page: JunkSearchWire) => release?.(page) };
}

async function startAndHold() {
  const probe = mount();
  act(() => probe.result.current.search.setQuery("oak"));
  act(() => probe.result.current.search.searchServer());
  await act(async () => {
    probe.resolve(answer("more"));
  });
  act(() => probe.result.current.search.searchServer());
  return probe;
}

it("returning to a term mid-ask shows searching, keeps the cached page, asks once", async () => {
  const probe = await startAndHold();
  expect(probe.result.current.search.phase).toBe("searching");
  // Leave to another term and back while the second page has not answered.
  act(() => probe.result.current.search.setQuery("ash"));
  act(() => probe.result.current.search.setQuery("oak"));
  expect(probe.result.current.search.phase).toBe("searching");
  expect(probe.result.current.search.nextCursor).toBe("more");
  expect(probe.calls).toEqual([
    ["oak", undefined],
    ["oak", "more"],
  ]);
});

it("the held page settling ends the wait, and a later return stays done", async () => {
  const probe = await startAndHold();
  await act(async () => {
    probe.resolve(answer(null));
  });
  expect(probe.result.current.search.phase).toBe("done");
  expect(probe.result.current.search.nextCursor).toBe(null);
  act(() => probe.result.current.search.setQuery("ash"));
  act(() => probe.result.current.search.setQuery("oak"));
  expect(probe.result.current.search.phase).toBe("done");
  expect(probe.calls).toEqual([
    ["oak", undefined],
    ["oak", "more"],
  ]);
});
