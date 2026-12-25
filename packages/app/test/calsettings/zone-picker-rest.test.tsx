/** @vitest-environment jsdom */
/**
 * A value that becomes unavailable (unread, null) closes its menu for good: when the value returns, the menu
 * stays closed and its search field is empty, not still open with the old words. A rerender that changes only
 * the callback identity keeps the open menu and its words.
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type ChoiceItem, Choice } from "../../src/calsettings/view/Choice.js";

afterEach(cleanup);

const ITEMS: ChoiceItem[] = [
  { key: "UTC", label: "UTC" },
  { key: "Europe/Zurich", label: "Europe/Zurich" },
];

const choice = (over: { value?: ChoiceItem | null; onPick?: ((key: string) => void) | undefined } = {}) => {
  const { value = ITEMS[0]!, onPick = vi.fn() } = over;
  return (
    <Choice label="Zone" items={ITEMS} value={value} onPick={onPick} find={{ label: "Find", most: 8 }} />
  );
};

const open = () => fireEvent.click(screen.getByRole("button", { name: /Zone/ }));
const menu = () => screen.getByRole("dialog", { name: "Zone" });
const findBox = () => screen.getByRole("textbox", { name: "Find" }) as HTMLInputElement;
const choices = () =>
  within(menu())
    .getAllByRole("menuitemradio")
    .map((item) => item.textContent);

describe("the choice menu does not reopen after its value went away", () => {
  it("value back from null leaves the menu closed and empty, and nothing picked", () => {
    const onPick = vi.fn();
    const view = render(choice({ onPick }));
    open();
    fireEvent.change(findBox(), { target: { value: "abc" } });
    view.rerender(choice({ onPick, value: null }));
    view.rerender(choice({ onPick }));
    expect(screen.queryByRole("dialog", { name: "Zone" })).toBeNull();
    expect(onPick).not.toHaveBeenCalled();
    open();
    expect(findBox().value).toBe("");
    expect(choices()).toEqual(["UTC", "Europe/Zurich"]);
  });

  it("dropping onPick and giving it back leaves the menu closed, and reopening works", () => {
    const onPick = vi.fn();
    const view = render(choice({ onPick }));
    open();
    fireEvent.change(findBox(), { target: { value: "abc" } });
    view.rerender(<Choice label="Zone" items={ITEMS} value={ITEMS[0]!} find={{ label: "Find", most: 8 }} />);
    view.rerender(choice({ onPick }));
    expect(screen.queryByRole("dialog", { name: "Zone" })).toBeNull();
    expect(onPick).not.toHaveBeenCalled();
    open();
    expect(findBox().value).toBe("");
    expect(choices()).toEqual(["UTC", "Europe/Zurich"]);
  });

  it("a rerender with a new callback identity keeps the open menu and its words", () => {
    const first = vi.fn();
    const second = vi.fn();
    const view = render(choice({ onPick: first }));
    open();
    fireEvent.change(findBox(), { target: { value: "abc" } });
    view.rerender(choice({ onPick: second }));
    expect(menu()).toBeTruthy();
    expect(findBox().value).toBe("abc");
    fireEvent.change(findBox(), { target: { value: "" } });
    fireEvent.click(within(menu()).getByRole("menuitemradio", { name: "Europe/Zurich" }));
    expect(second).toHaveBeenCalledWith("Europe/Zurich");
    expect(first).not.toHaveBeenCalled();
  });
});
