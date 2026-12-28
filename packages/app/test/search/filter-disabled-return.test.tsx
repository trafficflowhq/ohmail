/**
 * WHAT THE TEST ASKS: a refresh that empties the lists leaves the buttons disabled; the keys of the focused one return
 * to the search field. A button outside the rows keeps its place.
 */
/** @vitest-environment jsdom */
import { createRef, type RefObject } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { SearchFacetGroup, SearchListModel } from "@ohmail/app-logic/search";
import type { SearchBeside } from "../../src/search/beside.js";
import { SearchFilters } from "../../src/search/SearchFilters.js";

const pick = vi.fn();

vi.mock("../../src/text/index.js", () => ({
  useText: () => (key: string) => key,
  useLocale: () => "en",
}));

const tagged: readonly SearchFacetGroup[] = [
  {
    group: "tag",
    items: [{ pick: { group: "tag", key: "Blue", raw: "b" }, label: "Blue", count: null, pressed: false }],
  },
];

const full: readonly SearchFacetGroup[] = [
  { group: "from", items: [{ pick: { group: "from", key: "north", raw: null }, label: "north", count: 1 }] },
  {
    group: "folder",
    items: [{ pick: { group: "folder", key: "Work", raw: "Work" }, label: "Work", count: 1 }],
  },
  { group: "refine", items: [{ pick: { group: "refine" }, label: "With files", count: 1 }] },
  ...tagged,
];

function view(boxRef: RefObject<HTMLInputElement | null>, facets: readonly SearchFacetGroup[]) {
  const model = { facets, pick, boxRef } as unknown as SearchListModel;
  const beside = { words: { placeOfFolder: (path: string) => path } } as unknown as SearchBeside;
  return (
    <>
      <input ref={boxRef} aria-label="query" />
      <button type="button">outside</button>
      <SearchFilters model={model} beside={beside} more={null} />
    </>
  );
}

afterEach(() => {
  cleanup();
  pick.mockClear();
});

for (const opener of ["facetFrom", "facetPlace", "facetAttachment"]) {
  it(`${opener}: a disabled button gives the keys back to the search field`, () => {
    const boxRef = createRef<HTMLInputElement>();
    const mounted = render(view(boxRef, full));
    const before = mounted.getByText(opener).closest("button") as HTMLButtonElement;
    expect(before.disabled).toBe(false);
    before.focus();
    expect(document.activeElement).toBe(before);
    mounted.rerender(view(boxRef, tagged));
    const after = mounted.getByText(opener).closest("button") as HTMLButtonElement;
    expect(after.disabled).toBe(true);
    expect(document.activeElement).toBe(boxRef.current);
  });
}

it("a button outside the rows keeps its place when the lists go", () => {
  const boxRef = createRef<HTMLInputElement>();
  const mounted = render(view(boxRef, full));
  const outside = mounted.getByText("outside").closest("button") as HTMLButtonElement;
  outside.focus();
  expect(document.activeElement).toBe(outside);
  mounted.rerender(view(boxRef, tagged));
  expect(document.activeElement).toBe(outside);
});
