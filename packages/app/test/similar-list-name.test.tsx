/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("../src/text/index.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/text/index.js")>();
  return {
    ...real,
    useText: () => (key: string) => (key === "similarHead" ? "Similar" : key === "aria" ? "Search" : key),
  };
});
vi.mock("../src/search/SearchSort.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/search/SearchSort.js")>();
  return { ...real, SearchSort: () => null };
});
import { SearchResults } from "../src/search/SearchResults.js";

afterEach(cleanup);

const base = {
  beside: {},
  openId: null,
  model: {
    listing: "store",
    similarityFrom: 0,
    length: 1,
    scrollerRef: { current: null },
    window: { start: 0, end: 1, padTop: 0, padBottom: 0 },
    slotAt: () => ({ kind: "owed" }),
  },
};

it("a store's list of near matches is named like its heading, and exact matches keep the search name", () => {
  const near = { ...base, model: { ...base.model, similar: true } };
  const view = render(<SearchResults {...(near as unknown as Parameters<typeof SearchResults>[0])} />);
  expect(screen.getByRole("list", { name: "Similar" })).toBeTruthy();
  const exact = { ...base, model: { ...base.model, similarityFrom: null, similar: false } };
  view.rerender(<SearchResults {...(exact as unknown as Parameters<typeof SearchResults>[0])} />);
  expect(screen.getByRole("list", { name: "Search" })).toBeTruthy();
});
