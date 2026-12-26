/**
 * A trip row that arrives after the reload: when the open event was not in the first render's list, the
 * list scrolls to it once when it arrives, and later records ahead of it do not pull a reader back.
 */
/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ViewEvent } from "@ohmail/app-logic/calendar";
import { AgendaView } from "../../src/agenda/index.js";
import { actLog, date, ev, FIRST_REACH, NO_EDGE, rangeInput, Words } from "../support/range-world.js";

const trip = ev("trip", "Trip", date(2026, 11, 25), date(2026, 11, 27));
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

describe("a trip row that arrives after the empty list", () => {
  it("scrolls once to the open trip when the trip arrives", () => {
    const { rerender } = render(view([]));
    expect(calls).toHaveLength(0);
    rerender(view([trip]));
    expect(calls).toHaveLength(1);
    const buttons = screen.getAllByRole("button", { name: /Trip/ });
    expect(buttons[0].getAttribute("aria-expanded")).toBe("true");
    expect(calls[0].opts).toEqual({ block: "nearest" });
    expect(calls[0].el.contains(buttons[0])).toBe(true);
  });

  it("does not scroll again when new records arrive before the open row", () => {
    const { rerender } = render(view([]));
    rerender(view([trip]));
    expect(calls).toHaveLength(1);
    rerender(view([early, trip]));
    expect(calls).toHaveLength(1);
  });
});
