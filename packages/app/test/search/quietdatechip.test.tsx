/**
 * WHAT THE TEST ASKS: a search link may supply the date while the Date dialog is open. The dialog must not stay
 * or come back; the supplied range shows as a pressed label whose press clears it, and pressing Date again
 * offers the dialog with its apply disabled.
 */
/** @vitest-environment jsdom */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { SearchDates, SearchListModel } from "@ohmail/app-logic/search";
import { SearchRefine } from "../../src/search/SearchNarrow.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import searchEn from "../../messages/search.en.json" with { type: "json" };

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ host: { session: { today: new Date(2026, 11, 25) } } }),
}));

const setDate = vi.fn();
function wrap(date: SearchDates | null) {
  const model = { date, unread: false, setDate, setUnread: () => {} } as unknown as SearchListModel;
  return (
    <TextProvider locale="en" messages={searchEn as Messages} timeZone="UTC">
      <SearchRefine model={model} />
    </TextProvider>
  );
}

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  setDate.mockClear();
});

it("a date supplied by a link keeps the menu closed and one press clears it", () => {
  const view = render(wrap(null));
  fireEvent.click(view.getByRole("button", { name: "Date" }));
  expect(view.queryByRole("dialog")).not.toBeNull();
  view.rerender(wrap({ from: "2026-12-01", to: null }));
  expect(view.queryByRole("dialog")).toBeNull();
  fireEvent.click(view.getByRole("button", { name: /^Since / }));
  expect(setDate).toHaveBeenCalledTimes(1);
  expect(setDate).toHaveBeenCalledWith(null);
  view.rerender(wrap(null));
  expect(view.queryByRole("dialog")).toBeNull();
  expect(view.getByRole("button", { name: "Date" }).getAttribute("aria-expanded")).toBe("false");
});

it("pressing Date again offers the dialog with a disabled apply", () => {
  const view = render(wrap(null));
  fireEvent.click(view.getByRole("button", { name: "Date" }));
  expect(view.getAllByRole("dialog")).toHaveLength(1);
  const apply = view.getByRole<HTMLButtonElement>("menuitem", { name: "Apply" });
  expect(apply.disabled).toBe(true);
});
