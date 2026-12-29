/** @vitest-environment jsdom */
/**
 * A repeated FETCH answer repeats an envelope: the page and the search answer must list it once,
 * so the walk's keys reach the letter behind the repeat instead of pressing the same row again.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { JunkItemWire } from "../../src/screener/junk-answers.js";
import { junkKeyOf, useJunkWindow, type JunkWire } from "../../src/screener/junk-window.js";

afterEach(cleanup);

const row = (uid: number, mailboxId: string, uidValidity = "7"): JunkItemWire => ({
  mailboxId,
  uid,
  uidValidity,
  subject: "Invoice",
  from: { name: "Store", address: "shop@corner.example" },
  date: "2026-01-05T09:00:00.000Z",
  messageIdHeader: null,
  seen: false,
  origin: "provider",
});

function makeWire(): JunkWire {
  return {
    list: vi.fn(),
    body: vi.fn(),
    rescue: vi.fn(),
    dismissRescue: vi.fn(),
    search: vi.fn(),
    sweepPreview: vi.fn(),
    sweepRequest: vi.fn(),
    isGone: () => false,
    codeOf: () => null,
  };
}

it("a repeated envelope is listed once, on the page and in the search answer", async () => {
  const wire = makeWire();
  const page = {
    items: [row(42, "work"), row(42, "work"), row(41, "work")],
    mailboxes: [],
    nextCursor: null,
  };
  wire.list.mockResolvedValue(page);
  wire.search.mockResolvedValue({ ...page, truncated: false });
  const { result } = renderHook(() => useJunkWindow(false, vi.fn(), wire, (key) => key));
  await act(async () => {
    result.current.reload();
  });
  expect(result.current.visible.map(junkKeyOf)).toEqual(["work:7:42", "work:7:41"]);
  act(() => result.current.search.setQuery("Invoice"));
  await act(async () => {
    result.current.search.searchServer();
  });
  expect(result.current.search.hits.map(junkKeyOf)).toEqual(["work:7:42", "work:7:41"]);
});

it("rows in distinct mailboxes and epochs all stay, in order", async () => {
  const wire = makeWire();
  wire.list.mockResolvedValue({
    items: [row(42, "work"), row(42, "home"), row(42, "work", "8")],
    mailboxes: [],
    nextCursor: null,
  });
  const { result } = renderHook(() => useJunkWindow(false, vi.fn(), wire, (key) => key));
  await act(async () => {
    result.current.reload();
  });
  expect(result.current.visible.map(junkKeyOf)).toEqual(["work:7:42", "home:7:42", "work:8:42"]);
});
