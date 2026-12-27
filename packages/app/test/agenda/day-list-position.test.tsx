/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgendaView } from "../../src/agenda/index.js";
import { actLog, date, ev, FIRST_REACH, NO_EDGE, rangeInput, Words } from "../support/range-world.js";

vi.mock("../../src/calendar/patterns.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/calendar/patterns.js")>();
  return { ...actual, useMailPatterns: () => true };
});

afterEach(cleanup);

const events = [
  ev("a", "Almond", date(2026, 11, 11), date(2026, 11, 12)),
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
        from="2026-11-11"
        {...FIRST_REACH}
      />
    </Words>,
  );

const button = (title: string) =>
  screen.getAllByRole("button", { name: new RegExp(title) })[0] as HTMLElement;

/** Position within the list the row stands in, as the row reports it. */
const positions = (title: string) => {
  const item = button(title).closest('[role="listitem"]');
  return [item?.getAttribute("aria-posinset"), item?.getAttribute("aria-setsize")];
};

describe("each row's place within its own day", () => {
  it("counts from one in every day list", () => {
    view();
    expect(["Almond"].map(positions)).toEqual([["1", "1"]]);
    expect(["Birch", "Cedar"].map(positions)).toEqual([
      ["1", "2"],
      ["2", "2"],
    ]);
  });
  it("keeps one Tab stop, on the open row", () => {
    view();
    const stops = ["Almond", "Birch", "Cedar"].map((title) => {
      const b = button(title);
      return [b.getAttribute("tabindex"), b.getAttribute("aria-expanded")];
    });
    expect(stops).toEqual([
      ["-1", "false"],
      ["0", "true"],
      ["-1", "false"],
    ]);
  });
});
