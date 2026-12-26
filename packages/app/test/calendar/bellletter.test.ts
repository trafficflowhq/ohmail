/**
 * THE INVITATIONS BELL KEEPS AN UNANSWERED INVITATION: pressing it while the invitation letter is open carries the
 * invitation word along — when the panel is added and when it is removed again — so openFace still finds the pending
 * face afterwards. A stale word naming another letter than the open one is dropped, not spread along.
 */
import { describe, expect, it } from "vitest";
import { invitationsRoute } from "../../src/calendar/CalendarKeys.js";
import type { CalendarEventFace } from "../../src/calendar/faces.js";
import type { Route } from "../../src/frame/contract.js";
import { openFace } from "../../src/calendar/open-face.js";

const pending = { id: "i", waits: true } as unknown as CalendarEventFace;

function route(open: string, words: Record<string, string>): Route {
  return { place: "day", sub: "2026-12-25", open, stage: null, words };
}

function press(routeBefore: Route): Route {
  return { ...routeBefore, ...invitationsRoute(routeBefore) };
}

describe("the invitations bell keeps the pending invitation", () => {
  it("both destinations carry the invitation word and still resolve the pending face", () => {
    const opened = press(route("i", { invitation: "i" }));
    expect(opened.words).toEqual({ panel: "invitations", invitation: "i" });
    expect(opened).toMatchObject({ place: "day", sub: "2026-12-25", open: "i" });
    expect(openFace(opened, [], [], pending)).toBe(pending);
    const shut = press(opened);
    expect(shut.words).toEqual({ invitation: "i" });
    expect(shut).toMatchObject({ place: "day", sub: "2026-12-25", open: "i" });
    expect(openFace(shut, [], [], pending)).toBe(pending);
  });

  it("a word naming another letter than the open one is dropped", () => {
    const opened = press(route("e", { invitation: "i" }));
    expect(opened.words).toEqual({ panel: "invitations" });
    expect(opened).toMatchObject({ place: "day", sub: "2026-12-25", open: "e" });
  });
});
