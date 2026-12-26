/**
 * THE LATER EDGE FOLLOWING SPANS LOADED ON PURPOSE: a span loaded past the served window's last day
 * extends the last day held, so a view ending after it is no longer told to load days already here.
 * Only the later edge moves; the earlier edge and the input order are untouched.
 */
import { expect, it } from "vitest";
import { plainDate } from "@ohmail/cal-core";
import { edgeOf } from "../../src/calendar/window.js";

const TODAY = plainDate(2026, 12, 5);
const WINDOW = { daysBack: 2, daysAhead: 5, maxRows: 5000 };
const QUERY = { from: plainDate(2026, 12, 10), to: plainDate(2026, 12, 25) };

const span = (fromDay: number, toDay: number) => ({
  fromMs: Date.UTC(2026, 11, fromDay),
  toMs: Date.UTC(2026, 11, toDay),
});

it("stops asking for future days a loaded span reaches past the window", () => {
  // Without loaded spans the last day held is the tenth; the span to the eighteenth carries the edge on.
  expect(edgeOf(QUERY, { window: WINDOW, loaded: [span(11, 18)] }, TODAY)).toEqual({
    earlier: null,
    later: "2026-12-18",
  });
});

it("keeps the caller's order when loaded spans reach one after another", () => {
  const loaded = [span(19, 25), span(11, 18)];
  expect(edgeOf(QUERY, { window: WINDOW, loaded }, TODAY)).toEqual({ earlier: null, later: null });
  expect(loaded[0]).toEqual(span(19, 25));
  expect(loaded[1]).toEqual(span(11, 18));
});

it("leaves the edge at the served window where a loaded span starts with a gap", () => {
  // The eleventh is missing, so the loaded span from the twelfth does not connect to the tenth.
  expect(edgeOf(QUERY, { window: WINDOW, loaded: [span(12, 25)] }, TODAY)).toEqual({
    earlier: null,
    later: "2026-12-10",
  });
});
