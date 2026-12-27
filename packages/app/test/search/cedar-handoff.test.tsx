/**
 * WHAT THE TEST ASKS: clearing the focused sender chip by keyboard hands focus to the search field in people mode,
 * where the chip is removed at once; in the plain row the focus must not travel to the field.
 */
/** @vitest-environment jsdom */
import { createRef, type ReactNode, type RefObject } from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { SearchFacetItem, SearchListModel } from "@ohmail/app-logic/search";
import type { SearchBeside } from "../../src/search/beside.js";
import { SearchFilters } from "../../src/search/SearchFilters.js";

const pick = vi.fn();

vi.mock("../../src/text/index.js", () => ({
  useText: () => (key: string) => key,
  useLocale: () => "en",
}));

const alba = { pick: { group: "from" as const, key: "Alba", raw: null }, label: "Alba", count: 1 };

function view(
  boxRef: RefObject<HTMLInputElement | null>,
  items: readonly SearchFacetItem[],
  more: ReactNode,
) {
  const model = {
    facets: [{ group: "from", items }],
    pick,
    boxRef,
  } as unknown as SearchListModel;
  const beside = { words: { placeOfFolder: (path: string) => path } } as unknown as SearchBeside;
  return (
    <>
      <input ref={boxRef} aria-label="query" />
      <SearchFilters model={model} beside={beside} more={more} />
    </>
  );
}

afterEach(() => {
  cleanup();
  pick.mockClear();
});

it("gives the cleared sender's focus to the search field in people mode", () => {
  const boxRef = createRef<HTMLInputElement>();
  const pressed: SearchFacetItem = { ...alba, pressed: true };
  const letGo: SearchFacetItem = { ...alba, pressed: false };
  const mounted = render(view(boxRef, [pressed], <span>Unread</span>));
  const chip = mounted.getByText("Alba").closest("button") as HTMLButtonElement;
  chip.focus();
  fireEvent.click(chip, { detail: 0 });
  expect(pick).toHaveBeenCalledTimes(1);
  expect(pick).toHaveBeenCalledWith(pressed.pick);
  mounted.rerender(view(boxRef, [letGo], <span>Unread</span>));
  expect(mounted.queryByText("Alba")).toBeNull();
  expect(document.activeElement).toBe(boxRef.current);
});

it("keeps the focus on the sender picker in the plain row", () => {
  const boxRef = createRef<HTMLInputElement>();
  const pressed: SearchFacetItem = { ...alba, pressed: true };
  const letGo: SearchFacetItem = { ...alba, pressed: false };
  const mounted = render(view(boxRef, [pressed], null));
  const chip = mounted.getByText("Alba").closest("button") as HTMLButtonElement;
  chip.focus();
  fireEvent.click(chip, { detail: 0 });
  expect(pick).toHaveBeenCalledTimes(1);
  mounted.rerender(view(boxRef, [letGo], null));
  expect(document.activeElement?.textContent).toContain("facetFrom");
});
