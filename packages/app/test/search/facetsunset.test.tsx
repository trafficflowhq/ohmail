/**
 * WHAT THE TEST ASKS: a refresh that leaves no sender to show takes the open menu down with it - no expanded button
 * over an empty list - and one press later opens what is there. A sender who appears while the menu stays open is
 * shown without another press.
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
  Button: ({
    children,
    onPress,
    expanded,
    disabled,
  }: {
    children?: ReactNode;
    onPress?: () => void;
    expanded?: boolean;
    disabled?: boolean;
  }) => (
    <button type="button" aria-expanded={expanded} disabled={disabled} onClick={() => onPress?.()}>
      {children}
    </button>
  ),
  Menu: ({ open, children }: { open?: boolean; children?: ReactNode }) =>
    open ? <div data-testid="facet-menu">{children}</div> : null,
  MenuItem: ({ children, onPress }: { children?: ReactNode; onPress?: () => void }) => (
    <button type="button" onClick={() => onPress?.()}>
      {children}
    </button>
  ),
}));

function senderItem(label: string): SearchFacetItem {
  return { pick: { group: "from", key: label, raw: null }, label, count: 1, pressed: false };
}

function view(items: readonly SearchFacetItem[]) {
  const model = {
    facets: [{ group: "from", items }],
    pick: (facet: SearchFacetPick) => picks.seen.push(facet),
  } as unknown as SearchListModel;
  const beside = { words: { placeOfFolder: (path: string) => path } } as unknown as SearchBeside;
  return <SearchFilters model={model} beside={beside} more={null} />;
}

afterEach(() => {
  cleanup();
  picks.seen.length = 0;
});

it("drops the open menu when the last sender disappears, and a later press opens what is left", () => {
  const mounted = render(view([senderItem("Alba")]));
  fireEvent.click(mounted.getByText("facetFrom"));
  expect(mounted.getByTestId("facet-menu")).toBeTruthy();
  mounted.rerender(view([]));
  const button = mounted.getByText("facetFrom") as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  expect(button.getAttribute("aria-expanded")).toBe("false");
  expect(mounted.queryByTestId("facet-menu")).toBeNull();
  mounted.rerender(view([senderItem("Bram")]));
  expect(mounted.queryByTestId("facet-menu")).toBeNull();
  fireEvent.click(mounted.getByText("facetFrom"));
  expect(mounted.getByTestId("facet-menu").textContent).toBe("Bram");
});

it("keeps the menu open showing the sender who appears while it is open", () => {
  const mounted = render(view([senderItem("Alba")]));
  fireEvent.click(mounted.getByText("facetFrom"));
  mounted.rerender(view([senderItem("Bram")]));
  expect(mounted.queryByTestId("facet-menu")?.textContent).toBe("Bram");
});
