/**
 * WHAT THE TEST ASKS: while the place menu is closed, no folder name is resolved at all; once open it keeps the
 * opening order, the latest counts and picks, and goes quiet again when closed.
 */
/** @vitest-environment jsdom */
import type { ReactNode } from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { SearchFacetItem, SearchFacetPick, SearchListModel } from "@ohmail/app-logic/search";
import type { SearchBeside } from "../../src/search/beside.js";
import { SearchFilters } from "../../src/search/SearchFilters.js";

const picks = vi.hoisted(() => ({ seen: [] as SearchFacetPick[] }));
const placeOfFolder = vi.hoisted(() => vi.fn((path: string) => path));

vi.mock("../../src/text/index.js", () => ({
  useText: () => (key: string) => key,
  useLocale: () => "en",
}));

vi.mock("@ohmail/ui/base", () => ({
  // The row's replacement-focus hook is not what these tests watch; a stand-in keeps the import whole.
  useReplacementFocus: () => ({ onFocus: () => {}, onBlur: () => {} }),
  Button: ({ children, onPress }: { children?: ReactNode; onPress?: () => void }) => (
    <button type="button" onClick={() => onPress?.()}>
      {children}
    </button>
  ),
  Menu: ({ open, children }: { open?: boolean; children?: ReactNode }) =>
    open ? <div data-testid="facet-menu">{children}</div> : null,
  MenuItem: ({ children, note, onPress }: { children?: ReactNode; note?: string; onPress?: () => void }) => (
    <button type="button" data-note={note ?? undefined} onClick={() => onPress?.()}>
      {children}
    </button>
  ),
}));

function placeItem(key: string, count: number): SearchFacetItem {
  return { pick: { group: "folder", key, raw: key }, label: key, count, pressed: false };
}

function view(items: readonly SearchFacetItem[]) {
  const model = {
    facets: [{ group: "folder", items }],
    pick: (facet: SearchFacetPick) => picks.seen.push(facet),
  } as unknown as SearchListModel;
  const beside = { words: { placeOfFolder } } as unknown as SearchBeside;
  return <SearchFilters model={model} beside={beside} more={null} />;
}

function rows(view: ReturnType<typeof render>): HTMLElement[] {
  return [...view.getByTestId("facet-menu").children] as HTMLElement[];
}

afterEach(() => {
  cleanup();
  picks.seen.length = 0;
  placeOfFolder.mockClear();
});

it("resolves no place name while the menu stays closed", () => {
  const items = [placeItem("north", 1), placeItem("south", 2)];
  const mounted = render(view(items));
  mounted.rerender(view(items));
  expect(placeOfFolder).not.toHaveBeenCalled();
  expect(mounted.queryByTestId("facet-menu")).toBeNull();
  fireEvent.click(mounted.getByText("facetPlace"));
  const line = rows(mounted);
  expect(line.map((row) => row.textContent)).toEqual(["north", "south"]);
  expect(line.map((row) => row.getAttribute("data-note"))).toEqual(["1", "2"]);
  expect(placeOfFolder).toHaveBeenCalledTimes(2);
});

it("keeps order and picks when the list reorders, then stays quiet when closed again", () => {
  const opening = [placeItem("north", 1), placeItem("south", 2)];
  const mounted = render(view(opening));
  fireEvent.click(mounted.getByText("facetPlace"));
  const refreshed = [placeItem("south", 4), placeItem("north", 3), placeItem("east", 5)];
  mounted.rerender(view(refreshed));
  const line = rows(mounted);
  expect(line.map((row) => row.textContent)).toEqual(["north", "south", "east"]);
  expect(line.map((row) => row.getAttribute("data-note"))).toEqual(["3", "4", "5"]);
  fireEvent.click(line[0] as HTMLElement);
  expect(picks.seen).toHaveLength(1);
  expect(picks.seen[0]).toBe(refreshed[1].pick);
  placeOfFolder.mockClear();
  mounted.rerender(view([placeItem("north", 1)]));
  expect(placeOfFolder).not.toHaveBeenCalled();
  expect(mounted.queryByTestId("facet-menu")).toBeNull();
});
