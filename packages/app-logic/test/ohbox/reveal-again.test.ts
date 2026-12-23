/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { useRevealSelection, type RevealParts } from "../../src/ohbox/window.js";
import { stagedCursor } from "../../src/ohbox/staged-cursor.js";

afterEach(cleanup);

it("a letter closed and opened again from a link is brought into view again; one still open moves no list", () => {
  const scroller = document.createElement("div");
  const parts = (selectedId: string | null) =>
    ({
      input: { selectedId, rowSelector: ".oh-row" },
      listScrollerRef: { current: scroller },
      win: { start: 0, end: 9, offsetOf: () => 3000, scrollTo: () => undefined },
      rowIndexOf: () => 60,
      groupedResurfaced: [],
      windowIndexOf: (row: number) => row,
      staged,
    }) as unknown as RevealParts;
  const staged = stagedCursor(() => null);
  const { rerender } = renderHook(({ id }: { id: string | null }) => useRevealSelection(parts(id)), {
    initialProps: { id: "far" as string | null },
  });
  expect(scroller.scrollTop).toBe(3000);
  scroller.scrollTop = 0;
  rerender({ id: "far" });
  expect(scroller.scrollTop, "the list left the place the person scrolled to").toBe(0);
  rerender({ id: null });
  rerender({ id: "far" });
  expect(scroller.scrollTop, "the letter opened again stands out of view").toBe(3000);
});
