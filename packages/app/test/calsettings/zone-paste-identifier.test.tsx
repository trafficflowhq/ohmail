/** @vitest-environment jsdom */
/**
 * A zone pasted from a calendar file uses the original identifier (America/New_York). The search must match the
 * item's key as well as its label, so the identifier and its underscore form both find the zone.
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type ChoiceItem, Choice } from "../../src/calsettings/view/Choice.js";

afterEach(cleanup);

const ITEMS: ChoiceItem[] = [
  { key: "UTC", label: "UTC" },
  { key: "America/New_York", label: "America/New York" },
];

const choiceWithFind = (onPick: (key: string) => void) => (
  <Choice label="Zone" items={ITEMS} value={ITEMS[0]!} onPick={onPick} find={{ label: "Find", most: 1 }} />
);

const open = () => fireEvent.click(screen.getByRole("button", { name: /Zone/ }));
const menu = () => screen.getByRole("dialog", { name: "Zone" });
const findBox = () => screen.getByRole("textbox", { name: "Find" }) as HTMLInputElement;
const choices = () =>
  within(menu())
    .getAllByRole("menuitemradio")
    .map((item) => item.textContent);

describe("searching a zone by the identifier pasted from a calendar file", () => {
  it("the canonical identifier and its underscore form both find the zone, even with most set to one", () => {
    const onPick = vi.fn();
    render(choiceWithFind(onPick));
    open();
    fireEvent.change(findBox(), { target: { value: "America/New_York" } });
    expect(choices()).toEqual(["America/New York"]);
    fireEvent.change(findBox(), { target: { value: "new_york" } });
    expect(choices()).toEqual(["America/New York"]);
    fireEvent.click(within(menu()).getByRole("menuitemradio", { name: "America/New York" }));
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick).toHaveBeenCalledWith("America/New_York");
  });

  it("a search on the label's words still finds the same zone", () => {
    render(choiceWithFind(vi.fn()));
    open();
    fireEvent.change(findBox(), { target: { value: "New York" } });
    expect(choices()).toEqual(["America/New York"]);
  });
});
