/** @vitest-environment jsdom */
/**
 * A German city name finds the zone named after it: typing Wien or Zürich offers that zone alone, even with
 * most set to one, and the English city name still finds its zone in a fresh menu.
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type ChoiceItem, Choice } from "../../src/calsettings/view/Choice.js";

afterEach(cleanup);

const ITEMS: ChoiceItem[] = [
  { key: "UTC", label: "UTC" },
  { key: "Europe/Vienna", label: "Europe/Vienna" },
  { key: "Europe/Zurich", label: "Europe/Zurich" },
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

describe("searching a zone by its German city name", () => {
  it.each([
    ["Wien", "Europe/Vienna"],
    ["Zürich", "Europe/Zurich"],
  ])("typing %s offers that zone alone and picking it saves it", (typed, zone) => {
    const onPick = vi.fn();
    render(choiceWithFind(onPick));
    open();
    fireEvent.change(findBox(), { target: { value: typed } });
    expect(choices()).toEqual([zone]);
    fireEvent.click(within(menu()).getByRole("menuitemradio", { name: zone }));
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick).toHaveBeenCalledWith(zone);
  });

  it("typing the English city name still finds the zone in a fresh menu", () => {
    render(choiceWithFind(vi.fn()));
    open();
    fireEvent.change(findBox(), { target: { value: "New York" } });
    expect(choices()).toEqual(["America/New York"]);
  });
});
