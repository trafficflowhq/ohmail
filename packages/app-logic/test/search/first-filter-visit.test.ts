/** @vitest-environment jsdom */
/** A search opened with the field already empty and a filter pressed asks at once: no typing happened. */
import { renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const spies = vi.hoisted(() => ({ start: vi.fn() }));

vi.mock("@ohmail/client-engine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ohmail/client-engine")>();
  class FakeWalker {
    readonly subscribe = () => () => {};
    readonly revision = (): number => 0;
    readonly question = (): number => 0;
    readonly info = () => null;
    readonly failureCause = () => null;
    readonly state = (): "unavailable" => "unavailable";
    readonly stop = () => {};
    readonly clear = () => {};
    readonly start = spies.start;
  }
  return { ...actual, StoreSearchWalker: FakeWalker };
});

vi.mock("../../src/session/session-reask.js", () => ({ useSessionReask: () => false }));

import { useStorePass } from "../../src/search/store-pass.js";
import type { ServerSearchFilters, ServerSearchSort } from "@ohmail/client-engine";

type Engine = Parameters<typeof useStorePass>[0];

const engine = { serverSearchAvailable: () => false } as unknown as Engine;

interface Props {
  text: string;
  sort: ServerSearchSort;
  filters: ServerSearchFilters | undefined;
  blankAsks: boolean;
}

function renderPass(props: Props) {
  return renderHook((p: Props) => useStorePass(engine, p.text, p.sort, p.filters, null, p.blankAsks), {
    initialProps: props,
  });
}

beforeEach(() => spies.start.mockClear());

it.each([
  { label: "unread", filters: { unread: true } },
  { label: "the days", filters: { dateFrom: "2026-12-01T00:00:00.000Z" } },
])("a search opened with the field empty and $label pressed asks at once", ({ filters }) => {
  const { unmount } = renderPass({ text: "", sort: "date_desc", filters, blankAsks: true });
  expect(spies.start).toHaveBeenCalledTimes(1);
  const call = spies.start.mock.calls[0] ?? [];
  expect(call[0]).toEqual({ query: "", sort: "date_desc", filters });
  expect(typeof call[1]).toBe("function");
  expect(call[2]).toBe(0);
  expect(call[3]).toBe(0);
  unmount();
  spies.start.mockClear();
});

it("an empty field with nothing pressed asks nothing, and typing still waits", () => {
  const { rerender } = renderPass({ text: "", sort: "date_desc", filters: undefined, blankAsks: false });
  expect(spies.start).not.toHaveBeenCalled();
  rerender({ text: "train", sort: "date_desc", filters: undefined, blankAsks: false });
  expect(spies.start).toHaveBeenCalledTimes(1);
  const call = spies.start.mock.calls[0] ?? [];
  expect(call[0]).toEqual({ query: "train", sort: "date_desc" });
  expect(typeof call[1]).toBe("function");
  expect(call[2]).toBe(100);
  expect(call[3]).toBe(600);
});
