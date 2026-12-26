/** @vitest-environment jsdom */
/**
 * A group without a head must not become a role=group with an empty name: the screen reader would stop on a
 * group it cannot say. The headerless group's rows stay plain rows of the list.
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SuggestionList } from "../../src/base/index.js";

afterEach(() => {
  cleanup();
});

const GROUPS = [
  { head: "Your places", rows: [{ id: "a", primary: "Hall" }] },
  { rows: [{ id: "b", primary: "Station" }] },
];

describe("a group without a head", () => {
  it("is not a role=group with an empty name", () => {
    render(<SuggestionList id="pl" label="Places" groups={GROUPS} query="" active={1} placement="inline" />);
    const list = screen.getByRole("listbox", { name: "Places" });
    expect(screen.getAllByRole("group")).toHaveLength(1);
    expect(screen.getAllByRole("group")[0]!.getAttribute("aria-label")).toBe("Your places");
    const station = within(list).getByText("Station");
    expect(station.closest("[role=group]")).toBeNull();
  });

  it("keeps the named group whole and the headerless row still an option, selected by its index", () => {
    render(<SuggestionList id="pl" label="Places" groups={GROUPS} query="" active={1} placement="inline" />);
    const list = screen.getByRole("listbox", { name: "Places" });
    const own = within(list).getByRole("group", { name: "Your places" });
    expect(within(own).getAllByRole("option")).toHaveLength(1);
    expect(within(own).getByText("Hall")).toBeTruthy();
    const options = within(list).getAllByRole("option");
    expect(options.map((o) => o.id)).toEqual(["pl-0", "pl-1"]);
    expect(options[1]!.getAttribute("aria-selected")).toBe("true");
    expect(options[1]!.textContent).toContain("Station");
  });
});
