/**
 * WHAT THE TEST ASKS: the Date trigger opens a card with two date fields, which renders as a dialog, so the
 * trigger must promise a dialog, not a menu. The presets still run as before.
 */
/** @vitest-environment jsdom */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { SearchListModel } from "@ohmail/app-logic/search";
import { SearchRefine } from "../../src/search/SearchNarrow.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import searchEn from "../../messages/search.en.json" with { type: "json" };

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ host: { session: { today: new Date(2026, 11, 25) } } }),
}));

const setDate = vi.fn();
function model() {
  return { date: null, unread: false, setDate, setUnread: () => {} } as unknown as SearchListModel;
}

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

it("the Date trigger promises the dialog it opens", () => {
  const view = render(
    <TextProvider locale="en" messages={searchEn as Messages} timeZone="UTC">
      <SearchRefine model={model()} />
    </TextProvider>,
  );
  const opener = view.getByRole("button", { name: "Date" });
  fireEvent.click(opener);
  const card = view.getByRole("dialog");
  expect(opener.getAttribute("aria-haspopup")).toBe(card.getAttribute("role"));
  expect(opener.getAttribute("aria-expanded")).toBe("true");
});

it("a preset from the dialog still applies its window", () => {
  const view = render(
    <TextProvider locale="en" messages={searchEn as Messages} timeZone="UTC">
      <SearchRefine model={model()} />
    </TextProvider>,
  );
  fireEvent.click(view.getByRole("button", { name: "Date" }));
  fireEvent.click(view.getByRole("menuitem", { name: "This week" }));
  expect(setDate).toHaveBeenCalledTimes(1);
  expect(setDate).toHaveBeenLastCalledWith({ from: "2026-12-19", to: "2026-12-25" });
});
