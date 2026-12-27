/**
 * Scrolled down, the phone agenda on a new first day starts at its top; a refresh at the same day keeps
 * the reader's place.
 */
/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ViewEvent } from "@ohmail/app-logic/calendar";
import { AgendaView } from "../../src/agenda/index.js";
import { actLog, at, ev, FIRST_REACH, NO_EDGE, rangeInput, Words } from "../support/range-world.js";

const morning = (day: number): ViewEvent =>
  ev(`morning-${day}`, "Morning", at(2026, 11, day, 8), at(2026, 11, day, 10));
const month = Array.from({ length: 25 }, (_, i) => morning(i + 1));

const view = (anchor: string, events: ViewEvent[]) => (
  <Words>
    <AgendaView
      input={rangeInput({ device: "phone", anchor, events })}
      acts={actLog().acts}
      edge={NO_EDGE}
      {...FIRST_REACH}
    />
  </Words>
);

const list = () => document.querySelector<HTMLElement>("[data-scroll=calagenda]");

beforeEach(() => {
  // jsdom does no scrolling, so keep what the list is handed and give it back.
  let top = 0;
  vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation(function (this: Element, value: number) {
    top = value;
  });
  vi.spyOn(Element.prototype, "scrollTop", "get").mockImplementation(() => top);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("the phone agenda after scrolling", () => {
  it("starts at the top when the picked day changes", () => {
    const { rerender } = render(view("2026-11-01", month));
    expect(list()).not.toBeNull();
    list()!.scrollTop = 700;
    rerender(view("2026-11-05", month));
    expect(list()!.scrollTop).toBe(0);
  });

  it("keeps the place when only the events change at the same day", () => {
    const { rerender } = render(view("2026-11-01", month));
    list()!.scrollTop = 300;
    rerender(view("2026-11-01", month.slice()));
    expect(list()!.scrollTop).toBe(300);
  });
});
