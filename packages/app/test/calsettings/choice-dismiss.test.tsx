/** @vitest-environment jsdom */
/**
 * Closing a choice menu with Escape takes the typed words away with it: reopening starts from an empty field
 * and the whole list, not the words that matched nothing last time.
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type ChoiceItem, Choice } from "../../src/calsettings/view/Choice.js";

afterEach(cleanup);

const ITEMS: ChoiceItem[] = [
  { key: "UTC", label: "UTC" },
  { key: "Europe/Zurich", label: "Europe/Zurich" },
];

const choiceWithFind = (onPick: (key: string) => void) => (
  <Choice label="Zone" items={ITEMS} value={ITEMS[0]!} onPick={onPick} find={{ label: "Find", most: 8 }} />
);

const open = () => fireEvent.click(screen.getByRole("button", { name: /Zone/ }));
const menu = () => screen.getByRole("dialog", { name: "Zone" });
const findBox = () => screen.getByRole("textbox", { name: "Find" }) as HTMLInputElement;
const choices = () =>
  within(menu())
    .getAllByRole("menuitemradio")
    .map((item) => item.textContent);

describe("closing the choice menu clears the search words", () => {
  it("Escape closes without picking, and reopening shows an empty field and every choice", () => {
    const onPick = vi.fn();
    render(choiceWithFind(onPick));
    open();
    fireEvent.change(findBox(), { target: { value: "missing" } });
    expect(findBox().value).toBe("missing");
    fireEvent.keyDown(findBox(), { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Zone" })).toBeNull();
    expect(onPick).not.toHaveBeenCalled();
    open();
    expect(menu()).toBeTruthy();
    expect(findBox().value).toBe("");
    expect(choices()).toEqual(["UTC", "Europe/Zurich"]);
  });

  it("a picked choice clears the words, and reopening starts empty", () => {
    const onPick = vi.fn();
    render(choiceWithFind(onPick));
    open();
    fireEvent.change(findBox(), { target: { value: "Zurich" } });
    fireEvent.click(within(menu()).getByRole("menuitemradio", { name: "Europe/Zurich" }));
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick).toHaveBeenCalledWith("Europe/Zurich");
    expect(screen.queryByRole("dialog", { name: "Zone" })).toBeNull();
    open();
    expect(findBox().value).toBe("");
    expect(choices()).toEqual(["UTC", "Europe/Zurich"]);
  });
});
