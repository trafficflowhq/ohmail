/** @vitest-environment jsdom */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgendaView } from "../../src/agenda/index.js";
import type { ViewEvent } from "@ohmail/app-logic/calendar";
import { actLog, date, ev, FIRST_REACH, NO_EDGE, rangeInput, Words } from "../support/range-world.js";

vi.mock("../../src/calendar/patterns.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/calendar/patterns.js")>();
  return { ...actual, useMailPatterns: () => true };
});

afterEach(cleanup);

const birch = ev("b", "Birch", date(2026, 11, 12), date(2026, 11, 13));
const cedar = ev("c", "Cedar", date(2026, 11, 12), date(2026, 11, 13));
const almond = ev("a", "Almond", date(2026, 11, 11), date(2026, 11, 12));

const view = (events: ViewEvent[], open: string | null) => (
  <Words>
    <AgendaView
      input={rangeInput({ events, open })}
      acts={actLog().acts}
      edge={NO_EDGE}
      from="2026-11-11"
      {...FIRST_REACH}
    />
  </Words>
);

const row = (title: string) => screen.getAllByRole("button", { name: new RegExp(title) })[0] as HTMLElement;

const tabs = () => ["Almond", "Birch", "Cedar"].map((t) => row(t).getAttribute("tabindex"));

describe("the keys stay on the same trip", () => {
  it("when an earlier arrival comes before it", () => {
    const { rerender } = render(view([birch, cedar], null));
    act(() => row("Cedar").focus());
    expect(row("Cedar").getAttribute("tabindex")).toBe("0");
    rerender(view([almond, birch, cedar], null));
    expect(document.activeElement).toBe(row("Cedar"));
    expect(tabs()).toEqual(["-1", "-1", "0"]);
  });
  it("keep the open row the stop while open and after it closes", () => {
    const { rerender } = render(view([birch, cedar], null));
    rerender(view([almond, birch, cedar], "b"));
    expect(tabs()).toEqual(["-1", "0", "-1"]);
    rerender(view([almond, birch, cedar], null));
    expect(tabs()).toEqual(["-1", "0", "-1"]);
  });
});
