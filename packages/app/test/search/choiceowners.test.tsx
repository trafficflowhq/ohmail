/**
 * WHAT THE TEST ASKS: the choice lists inside the search dialogs are menus with a name, so a reader hears which
 * list a group of choices belongs to. The empty list is not a menu.
 */
/** @vitest-environment jsdom */
import type { ComponentProps } from "react";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { SearchListModel } from "@ohmail/app-logic/search";
import { SearchPersonRow, SearchRefine } from "../../src/search/SearchNarrow.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import searchEn from "../../messages/search.en.json" with { type: "json" };

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ host: { session: { today: new Date(2026, 11, 25) } } }),
}));

const setDate = vi.fn();
const setPerson = vi.fn();

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

function draw(node: React.ReactNode) {
  return render(
    <TextProvider locale="en" messages={searchEn as Messages} timeZone="UTC">
      {node}
    </TextProvider>,
  );
}

it("the Date dialog holds named menus for the presets and for Apply", () => {
  const model = { date: null, unread: false, setDate, setUnread: () => {} } as unknown as SearchListModel;
  const view = draw(<SearchRefine model={model} />);
  fireEvent.click(view.getByRole("button", { name: "Date" }));
  const dialog = view.getByRole("dialog");
  const presets = within(dialog).getByRole("menu", { name: "Date" });
  expect(within(presets).getAllByRole("menuitem")).toHaveLength(3);
  expect(within(presets).getByRole("menuitem", { name: "This week" })).toBeTruthy();
  const applyMenu = within(dialog).getByRole("menu", { name: "Apply" });
  const applyItem = within(applyMenu).getByRole("menuitem", { name: "Apply" });
  expect(applyItem.disabled).toBe(true);
  fireEvent.click(within(dialog).getByRole("menuitem", { name: "This week" }));
  expect(setDate).toHaveBeenCalledTimes(1);
  expect(setDate).toHaveBeenLastCalledWith({ from: "2026-12-19", to: "2026-12-25" });
});

it("the From menu is named and drops its menu role when nothing matches", () => {
  const model = { person: null, setPerson } as unknown as ComponentProps<typeof SearchPersonRow>["model"];
  const beside = {
    people: () => [{ name: "Cedar", address: "cedar@example.org", count: 1, lastAt: 0 }],
  } as unknown as ComponentProps<typeof SearchPersonRow>["beside"];
  const view = draw(<SearchPersonRow model={model} beside={beside} />);
  fireEvent.click(view.getByRole("button", { name: "From" }));
  const dialog = view.getByRole("dialog");
  const menu = within(dialog).getByRole("menu", { name: "From" });
  expect(within(menu).getByRole("menuitem", { name: /Cedar/ })).toBeTruthy();
  const box = within(dialog).getByRole("textbox");
  expect(menu.contains(box)).toBe(false);
  fireEvent.change(box, { target: { value: "zzzz" } });
  expect(within(dialog).queryByRole("menu")).toBeNull();
});
