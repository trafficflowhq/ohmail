/**
 * WHAT THE TEST ASKS: the sender menu keeps the positions from the opening press when the archive later answers
 * the names with addresses, and each slot keeps the newest item, count and pick.
 */
/** @vitest-environment jsdom */
import type { ReactNode } from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { SearchFacetItem, SearchFacetPick, SearchListModel } from "@ohmail/app-logic/search";
import type { SearchBeside } from "../../src/search/beside.js";
import { SearchFilters } from "../../src/search/SearchFilters.js";

const picks = vi.hoisted(() => ({ seen: [] as SearchFacetPick[] }));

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

function senderItem(key: string, label: string, raw: string | null, count: number): SearchFacetItem {
  return { pick: { group: "from", key, raw }, label, count, pressed: false };
}

function view(items: readonly SearchFacetItem[]) {
  const model = {
    facets: [{ group: "from", items }],
    pick: (facet: SearchFacetPick) => picks.seen.push(facet),
  } as unknown as SearchListModel;
  const beside = { words: { placeOfFolder: (path: string) => path } } as unknown as SearchBeside;
  return <SearchFilters model={model} beside={beside} more={null} />;
}

function rows(view: ReturnType<typeof render>): HTMLElement[] {
  return [...view.getByTestId("facet-menu").children] as HTMLElement[];
}

afterEach(() => {
  cleanup();
  picks.seen.length = 0;
});

it("keeps the opening order when names give way to addresses", () => {
  const opening = [
    senderItem("Alba", "Alba", "east@box.test", 1),
    senderItem("Bram", "Bram", "west@box.test", 1),
  ];
  const mounted = render(view(opening));
  fireEvent.click(mounted.getByText("facetFrom"));
  const refreshed = [
    senderItem("west@box.test", "west@box.test", "west@box.test", 3),
    senderItem("EAST@box.test", "EAST@box.test", "EAST@box.test", 2),
  ];
  mounted.rerender(view(refreshed));
  const line = rows(mounted);
  expect(line.map((row) => row.textContent)).toEqual(["EAST@box.test", "west@box.test"]);
  expect(line.map((row) => row.getAttribute("data-note"))).toEqual(["2", "3"]);
  fireEvent.click(line[0] as HTMLElement);
  expect(picks.seen).toHaveLength(1);
  expect(picks.seen[0]).toBe(refreshed[1].pick);
});

it("holds the order when the keys stay and the order flips", () => {
  const opening = [senderItem("Alba", "Alba", null, 1), senderItem("Bram", "Bram", null, 1)];
  const mounted = render(view(opening));
  fireEvent.click(mounted.getByText("facetFrom"));
  mounted.rerender(view([senderItem("Bram", "Bram", null, 2), senderItem("Alba", "Alba", null, 1)]));
  expect(rows(mounted).map((row) => row.textContent)).toEqual(["Alba", "Bram"]);
});
