/**
 * WHAT THE TEST ASKS: a refresh that empties an open filter must not leave the keys on the page body; they return to
 * the search field. A plain close while the list stays returns them to the opener.
 */
/** @vitest-environment jsdom */
import { createRef, type RefObject } from "react";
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

const sender: SearchFacetItem = { pick: { group: "from", key: "Alba", raw: null }, label: "Alba", count: 1 };
const folder: SearchFacetItem = {
  pick: { group: "folder", key: "Work", raw: "Work" },
  label: "Work",
  count: 1,
};

function view(
  boxRef: RefObject<HTMLInputElement | null>,
  group: "from" | "folder",
  items: readonly SearchFacetItem[],
) {
  const model = { facets: [{ group, items }], pick, boxRef } as unknown as SearchListModel;
  const beside = { words: { placeOfFolder: (path: string) => path } } as unknown as SearchBeside;
  return (
    <>
      <input ref={boxRef} aria-label="query" />
      <SearchFilters model={model} beside={beside} more={null} />
    </>
  );
}

const cases = [
  { group: "from" as const, opener: "facetFrom", item: sender },
  { group: "folder" as const, opener: "facetPlace", item: folder },
];

afterEach(() => {
  cleanup();
  pick.mockClear();
});

for (const one of cases) {
  it(`${one.group} group: an emptied list hands the keys back to the search field`, () => {
    const boxRef = createRef<HTMLInputElement>();
    const mounted = render(view(boxRef, one.group, [one.item]));
    fireEvent.click(mounted.getByText(one.opener));
    const item = mounted.getByRole("menuitem");
    expect(document.activeElement).toBe(item);
    mounted.rerender(view(boxRef, one.group, []));
    expect(mounted.queryByRole("menu")).toBeNull();
    const opener = mounted.getByText(one.opener).closest("button") as HTMLButtonElement;
    expect(opener.disabled).toBe(true);
    expect(document.activeElement).toBe(boxRef.current);
  });
}

it("Escape while the sender stays gives the keys back to the opener", () => {
  const boxRef = createRef<HTMLInputElement>();
  const mounted = render(view(boxRef, "from", [sender]));
  fireEvent.click(mounted.getByText("facetFrom"));
  fireEvent.keyDown(mounted.getByRole("menuitem"), { key: "Escape" });
  expect(mounted.queryByRole("menu")).toBeNull();
  const opener = mounted.getByText("facetFrom").closest("button") as HTMLButtonElement;
  expect(opener.disabled).toBe(false);
  expect(document.activeElement).toBe(opener);
});
