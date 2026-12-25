/**
 * WHAT THE TEST ASKS: the date button shows the year when a boundary lies outside the current year, so a day in
 * an earlier year reads "Bis 6. Jan. 2024", not just "Bis 6. Jan."; the current year stays bare.
 */
/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { SearchDates, SearchListModel } from "@ohmail/app-logic/search";
import { SearchRefine } from "../../src/search/SearchNarrow.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import searchDe from "../../messages/search.de.json" with { type: "json" };

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ host: { session: { today: new Date(2026, 11, 25) } } }),
}));

function model(date: SearchDates | null) {
  return {
    date,
    unread: false,
    setDate: () => {},
    setUnread: () => {},
  } as unknown as SearchListModel;
}

function button(date: SearchDates | null): string {
  const view = render(
    <TextProvider locale="de" messages={searchDe as Messages} timeZone="UTC">
      <SearchRefine model={model(date)} />
    </TextProvider>,
  );
  return view.getByRole("button", { name: /Jan|Datum/ }).textContent ?? "";
}

afterEach(() => {
  cleanup();
});

it("an open start with a past year shows the year on the end", () => {
  expect(button({ from: null, to: "2024-01-06" })).toBe("Bis 6. Jan. 2024");
});

it("a whole interval inside a past year keeps its year on both ends", () => {
  expect(button({ from: "2024-01-02", to: "2024-01-06" })).toBe("2. Jan. 2024 – 6. Jan. 2024");
});

it("the current year stays without a year suffix", () => {
  expect(button({ from: null, to: "2026-01-06" })).toBe("Bis 6. Jan.");
});

it("a range crossing years keeps both suffixes", () => {
  expect(button({ from: "2024-01-02", to: "2026-01-06" })).toBe("2. Jan. 2024 – 6. Jan. 2026");
});
