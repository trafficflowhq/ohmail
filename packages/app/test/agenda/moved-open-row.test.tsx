/**
 * An open trip that a sync moves to another day lands in a new row: the list scrolls to the replacement
 * row once. Records joining before it, while it stays put, pull no reader back.
 */
/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ViewEvent } from "@ohmail/app-logic/calendar";
import { AgendaView } from "../../src/agenda/index.js";
import { actLog, date, ev, FIRST_REACH, NO_EDGE, rangeInput, Words } from "../support/range-world.js";

const tripOn = (start: [number, number, number], end: [number, number, number]) =>
  ev("trip", "Trip", date(...start), date(...end));
const early = ev("early", "Early day", date(2026, 11, 20), date(2026, 11, 20));

const view = (events: ViewEvent[]) => (
  <Words>
    <AgendaView
      input={rangeInput({ events, open: "trip" })}
      acts={actLog().acts}
      edge={NO_EDGE}
      from="2026-11-16"
      {...FIRST_REACH}
    />
  </Words>
);

let calls: { el: HTMLElement; opts: unknown }[] = [];
let was: PropertyDescriptor | undefined;

beforeEach(() => {
  calls = [];
  was = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
  HTMLElement.prototype.scrollIntoView = vi.fn(function (this: HTMLElement, opts?: unknown) {
    calls.push({ el: this, opts });
  });
});

afterEach(() => {
  cleanup();
  if (was) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", was);
  else delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
});

describe("an open trip that moves to another day", () => {
  it("scrolls to the replacement row once the trip lands on a later day", () => {
    const { rerender } = render(view([tripOn([2026, 11, 17], [2026, 11, 18])]));
    expect(calls).toHaveLength(1);
    rerender(view([tripOn([2026, 11, 25], [2026, 11, 26])]));
    expect(calls).toHaveLength(2);
    const buttons = screen.getAllByRole("button", { name: /Trip/ });
    expect(buttons[0].getAttribute("aria-expanded")).toBe("true");
    expect(calls[1].opts).toEqual({ block: "nearest" });
    expect(calls[1].el.contains(buttons[0])).toBe(true);
  });

  it("does not scroll again when a record joins before the trip on its own day", () => {
    const { rerender } = render(view([tripOn([2026, 11, 17], [2026, 11, 18])]));
    rerender(view([tripOn([2026, 11, 25], [2026, 11, 26])]));
    expect(calls).toHaveLength(2);
    rerender(view([early, tripOn([2026, 11, 25], [2026, 11, 26])]));
    expect(calls).toHaveLength(2);
  });
});
