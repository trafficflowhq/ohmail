/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useListWalk } from "../../src/place-list/walk.js";

const labels = { next: "Next", prev: "Previous", open: "Open" };

it("reopens the first letter when a list empties away and comes back", () => {
  const open = vi.fn();
  const { rerender } = renderHook(
    ({ list, order }) =>
      useListWalk({
        list,
        columns: 2 as const,
        arrival: "first" as const,
        order,
        openId: null,
        open,
        labels,
      }),
    { initialProps: { list: "place/a", order: ["one"] } },
  );
  rerender({ list: "place/b", order: [] });
  rerender({ list: "place/a", order: ["one"] });
  expect(open.mock.calls).toEqual([["one"], ["one"]]);
});

it("keeps a letter closed when the current list empties and refills", () => {
  const open = vi.fn();
  const { rerender } = renderHook(
    ({ order }) =>
      useListWalk({
        list: "place/a",
        columns: 2 as const,
        arrival: "first" as const,
        order,
        openId: null,
        open,
        labels,
      }),
    { initialProps: { order: ["one"] } },
  );
  rerender({ order: [] });
  rerender({ order: ["one"] });
  expect(open.mock.calls).toEqual([["one"]]);
});
