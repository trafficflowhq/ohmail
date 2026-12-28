/**
 * LEAVING A MAIL SUGGESTION: pressing the invitations key from the letter list must not carry the suggestion's
 * open letter into the calendar — no event card there can be that letter — while a place that does show events
 * keeps its open id untouched.
 */
import { describe, expect, it } from "vitest";
import { invitationsRoute } from "../../src/calendar/CalendarKeys.js";
import type { Route } from "../../src/frame/contract.js";

function fromMailRoute(open: string): Route {
  return { place: "frommail", sub: null, open, stage: null, words: {} };
}

describe("invitations route leaves a mail suggestion", () => {
  it("from the letter list it drops the open letter and lands on the week", () => {
    expect(invitationsRoute(fromMailRoute("found-42"))).toEqual({
      place: "week",
      sub: null,
      open: null,
      words: { panel: "invitations" },
    });
  });

  it("from search it keeps day and open event", () => {
    const route: Route = { place: "calsearch", sub: "2026-12-25", open: "event-42", stage: null, words: {} };
    expect(invitationsRoute(route)).toEqual({
      place: "week",
      sub: "2026-12-25",
      open: "event-42",
      words: { panel: "invitations" },
    });
  });
});
