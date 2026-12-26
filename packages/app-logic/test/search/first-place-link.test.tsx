/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { Filter, Pressed } from "../../src/search/facets.js";
import { NONE_PRESSED } from "../../src/search/facets.js";
import { filtersFromLink, useSearchFilterLink } from "../../src/search/link.js";
import { NO_NARROWING } from "../../src/search/question.js";

function mountWith(onRefine: (words: Record<string, string>) => void) {
  return renderHook(
    (pressed: Pressed) =>
      useSearchFilterLink({ query: "", openId: null, linkWords: {}, onRefine }, pressed, NO_NARROWING),
    { initialProps: NONE_PRESSED },
  );
}

it("keeps a first folder pick on the link while the other words stay empty", () => {
  const onRefine = vi.fn((_words: Record<string, string>) => undefined);
  const { rerender, unmount } = mountWith(onRefine);
  expect(onRefine).not.toHaveBeenCalled();
  const pick: Filter = { group: "folder", raw: "Work/Bills", label: "Bills", exactPath: true };
  rerender([pick]);
  expect(onRefine).toHaveBeenCalledTimes(1);
  const words = onRefine.mock.lastCall?.[0];
  expect(words?.folder).toBe("Work/Bills");
  expect(filtersFromLink(words ?? {}, () => "Files")).toEqual([pick]);
  unmount();
});

it("keeps the Files pick alone on the link", () => {
  const onRefine = vi.fn((_words: Record<string, string>) => undefined);
  const { rerender, unmount } = mountWith(onRefine);
  expect(onRefine).not.toHaveBeenCalled();
  const pick: Filter = { group: "refine", label: "Files" };
  rerender([pick]);
  expect(onRefine).toHaveBeenCalledTimes(1);
  const words = onRefine.mock.lastCall?.[0];
  expect(words?.files).toBe("1");
  expect(filtersFromLink(words ?? {}, () => "Files")).toEqual([pick]);
  unmount();
});
