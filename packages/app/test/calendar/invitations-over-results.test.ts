/**
 * KEEPING A SEARCH: pressing the invitations key from a calendar search with a typed query must keep the query
 * and the search place, so opening and closing the invitation panel does not lose what was searched. A blank
 * query still lands on the week as before.
 */
import { describe, expect, it } from "vitest";
import { invitationsRoute } from "../../src/calendar/CalendarKeys.js";
import type { Route } from "../../src/frame/contract.js";

function searching(words: Route["words"]): Route {
  return { place: "calsearch", sub: "2026-12-27", open: "event-42", stage: null, words };
}

describe("invitations route keeps a calendar search", () => {
  it("first press keeps the query, the day and the open event", () => {
    expect(invitationsRoute(searching({ q: "choir", panel: "agenda" }))).toEqual({
      place: "calsearch",
      sub: "2026-12-27",
      open: "event-42",
      words: { q: "choir", panel: "invitations" },
    });
  });

  it("pressing again on the result toggles the panel and keeps the query", () => {
    const first = invitationsRoute(searching({ q: "choir", panel: "agenda" }));
    expect(invitationsRoute({ ...searching({ q: "choir", panel: "agenda" }), ...first })).toEqual({
      place: "calsearch",
      sub: "2026-12-27",
      open: "event-42",
      words: { q: "choir" },
    });
  });

  it("an empty query still lands on the week with the panel on", () => {
    expect(invitationsRoute(searching({}))).toEqual({
      place: "week",
      sub: "2026-12-27",
      open: "event-42",
      words: { panel: "invitations" },
    });
  });
});
