/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AgendaView } from "../../src/agenda/index.js";
import { actLog, date, ev, FIRST_REACH, NO_EDGE, rangeInput, Words } from "../support/range-world.js";

afterEach(cleanup);

const events = [
  ev("b", "Birch", date(2026, 11, 12), date(2026, 11, 13)),
  ev("c", "Cedar", date(2026, 11, 12), date(2026, 11, 13)),
];

const view = () =>
  render(
    <Words>
      <AgendaView
        input={rangeInput({ events, open: "b" })}
        acts={actLog().acts}
        edge={NO_EDGE}
        from="2026-11-12"
        {...FIRST_REACH}
      />
    </Words>,
  );

const button = (title: string) =>
  screen.getAllByRole("button", { name: new RegExp(title) })[0] as HTMLElement;

describe("each appointment counted in the daily list", () => {
  it("wraps every row in its own listitem owning its button", () => {
    view();
    const list = button("Birch").closest('[role="list"]');
    const items = Array.from(list?.querySelectorAll('[role="listitem"]') ?? []);
    expect(items).toHaveLength(2);
    expect(items.map((i) => i.querySelectorAll('[role="button"]').length)).toEqual([1, 1]);
    expect(items.map((i) => i.textContent)).toEqual([
      expect.stringContaining("Birch"),
      expect.stringContaining("Cedar"),
    ]);
  });
  it("keeps both rows as Tab stops, only the open one expanded", () => {
    view();
    const stops = ["Birch", "Cedar"].map((title) => {
      const b = button(title);
      return [b.getAttribute("tabindex"), b.getAttribute("aria-expanded")];
    });
    expect(stops).toEqual([
      ["0", "true"],
      ["0", "false"],
    ]);
  });
});
