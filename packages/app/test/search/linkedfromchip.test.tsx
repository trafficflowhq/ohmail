/**
 * WHAT THE TEST ASKS: a sender restored from a link keeps its chip when the people filters arrive, and one press on
 * that chip still releases the filter.
 */
/** @vitest-environment jsdom */
import type { ReactNode } from "react";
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

const cedar = ["cedar", "example.invalid"].join("@");

function senderItem(label: string, raw: string, pressed: boolean): SearchFacetItem {
  return { pick: { group: "from", key: label, raw }, label, count: 1, pressed };
}

function view(items: readonly SearchFacetItem[], more: ReactNode) {
  const model = {
    facets: [{ group: "from", items }],
    pick,
  } as unknown as SearchListModel;
  const beside = { words: { placeOfFolder: (path: string) => path } } as unknown as SearchBeside;
  return <SearchFilters model={model} beside={beside} more={more} />;
}

afterEach(() => {
  cleanup();
  pick.mockClear();
});

it("keeps the pressed sender's chip when the people filters arrive", () => {
  const item = senderItem("Cedar", cedar, true);
  const mounted = render(view([item], null));
  expect(mounted.queryAllByText("Cedar")).toHaveLength(1);
  mounted.rerender(view([item], <span>Unread</span>));
  expect(mounted.queryAllByText("Cedar")).toHaveLength(1);
  expect(mounted.queryByText("facetFrom")).toBeNull();
  fireEvent.click(mounted.getByText("Cedar"));
  expect(pick).toHaveBeenCalledTimes(1);
  expect(pick).toHaveBeenCalledWith(item.pick);
});

it("offers no sender picker once the sender is let go", () => {
  const item = senderItem("Cedar", cedar, false);
  const mounted = render(view([item], <span>Unread</span>));
  expect(mounted.queryByText("Cedar")).toBeNull();
  expect(mounted.queryByText("facetFrom")).toBeNull();
  mounted.rerender(view([item], null));
  expect(mounted.getByText("facetFrom")).toBeTruthy();
});
