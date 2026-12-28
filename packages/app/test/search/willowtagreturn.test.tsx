/**
 * WHAT THE TEST ASKS: a refresh that removes the tags must not leave the keys on the page body, whether the opener or
 * an open menu item held them; they land on the search field. With the tags still there, Escape gives them back to the opener.
 */
/** @vitest-environment jsdom */
import { createRef, type RefObject } from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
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

function view(boxRef: RefObject<HTMLInputElement | null>, facets: readonly SearchFacetGroup[]) {
  const model = { facets, pick, boxRef } as unknown as SearchListModel;
  const beside = { words: { placeOfFolder: (path: string) => path } } as unknown as SearchBeside;
  return (
    <>
      <input ref={boxRef} aria-label="query" />
      <SearchFilters model={model} beside={beside} more={null} />
    </>
  );
}

afterEach(() => {
  cleanup();
  pick.mockClear();
});

it("the opener loses the keys to the search field when the tags go", () => {
  const boxRef = createRef<HTMLInputElement>();
  const mounted = render(view(boxRef, tagged));
  const opener = mounted.getByText("title").closest("button") as HTMLButtonElement;
  opener.focus();
  expect(document.activeElement).toBe(opener);
  mounted.rerender(view(boxRef, []));
  expect(document.activeElement).toBe(boxRef.current);
});

it("an open menu item loses the keys to the search field when the tags go", () => {
  const boxRef = createRef<HTMLInputElement>();
  const mounted = render(view(boxRef, tagged));
  fireEvent.click(mounted.getByText("title"));
  const item = mounted.getByRole("menuitem");
  expect(document.activeElement).toBe(item);
  mounted.rerender(view(boxRef, []));
  expect(mounted.queryByRole("menu")).toBeNull();
  expect(document.activeElement).toBe(boxRef.current);
});

it("Escape with the tags still there gives the keys back to the opener", () => {
  const boxRef = createRef<HTMLInputElement>();
  const mounted = render(view(boxRef, tagged));
  fireEvent.click(mounted.getByText("title"));
  fireEvent.keyDown(mounted.getByRole("menuitem"), { key: "Escape" });
  expect(mounted.queryByRole("menu")).toBeNull();
  const opener = mounted.getByText("title").closest("button") as HTMLButtonElement;
  expect(opener.disabled).toBe(false);
  expect(document.activeElement).toBe(opener);
});
