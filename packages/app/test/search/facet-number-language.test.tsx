/**
 * WHAT THE TEST ASKS: the place menu's counts read the way the person's locale writes numbers, and a press still
 * carries the item's own pick to the model.
 */
/** @vitest-environment jsdom */
import type { ReactNode } from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { SearchFacetItem, SearchFacetPick, SearchListModel } from "@ohmail/app-logic/search";
import type { SearchBeside } from "../../src/search/beside.js";
import { SearchFilters } from "../../src/search/SearchFilters.js";

const language = vi.hoisted(() => ({ code: "en" }));
const picks = vi.hoisted(() => ({ seen: [] as SearchFacetPick[] }));

vi.mock("../../src/text/index.js", () => ({
  useText: () => (key: string) => key,
  useLocale: () => language.code,
}));

vi.mock("@ohmail/ui/base", () => ({
  // The row's replacement-focus hook is not what these tests watch; a stand-in keeps the import whole.
  useReplacementFocus: () => ({ onFocus: () => {}, onBlur: () => {} }),
  Button: ({ children, onPress }: { children?: ReactNode; onPress?: () => void }) => (
    <button type="button" onClick={() => onPress?.()}>
      {children}
    </button>
  ),
  Menu: ({ open, children, anchored }: { open?: boolean; children?: ReactNode; anchored?: boolean }) =>
    open ? (
      <div data-testid="facet-menu" data-anchored={anchored ? "" : undefined}>
        {children}
      </div>
    ) : null,
  MenuItem: ({ children, note, onPress }: { children?: ReactNode; note?: string; onPress?: () => void }) => (
    <button type="button" data-note={note ?? undefined} onClick={() => onPress?.()}>
      {children}
    </button>
  ),
}));

function facetItem(key: string, count: number | null): SearchFacetItem {
  return { pick: { group: "folder", key, raw: null }, label: key, count, pressed: false };
}

function mount(items: readonly SearchFacetItem[]) {
  picks.seen.length = 0;
  const model = {
    facets: [{ group: "folder", items }],
    pick: (facet: SearchFacetPick) => picks.seen.push(facet),
  } as unknown as SearchListModel;
  const beside = { words: { placeOfFolder: (path: string) => path } } as unknown as SearchBeside;
  return render(<SearchFilters model={model} beside={beside} more={<span />} />);
}

function openPlaceMenu(view: ReturnType<typeof mount>): HTMLElement {
  const opener = view.getByText("facetPlace");
  fireEvent.click(opener);
  return opener;
}

afterEach(() => {
  cleanup();
  language.code = "en";
});

it.each([
  ["en", "12,345"],
  ["de", "12.345"],
] as const)("the place count reads grouped for %s", (code, grouped) => {
  language.code = code;
  const items = [facetItem("archive", 12345)];
  const view = mount(items);
  openPlaceMenu(view);
  // From the phone's foot, as every other menu there: never held at its button.
  expect(view.getByTestId("facet-menu").hasAttribute("data-anchored")).toBe(false);
  expect(view.getByText("archive").getAttribute("data-note")).toBe(grouped);
});

it("the pick of a counted place reaches the model as itself", () => {
  const items = [facetItem("archive", 12345)];
  const view = mount(items);
  openPlaceMenu(view);
  fireEvent.click(view.getByText("archive"));
  expect(picks.seen[0]).toBe(items[0].pick);
});

it.each(["en", "de"] as const)("a zero count and an unknown count stay apart in %s", (code) => {
  language.code = code;
  const items = [facetItem("inbox", 0), facetItem("archive", null)];
  const view = mount(items);
  openPlaceMenu(view);
  const rows = [...view.getByTestId("facet-menu").children];
  expect(rows.map((row) => row.textContent)).toEqual(["inbox", "archive"]);
  expect((rows[0] as HTMLElement).getAttribute("data-note")).toBe("0");
  expect(rows[1].getAttribute("data-note")).toBeNull();
});
