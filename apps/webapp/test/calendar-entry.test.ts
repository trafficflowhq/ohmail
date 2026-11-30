import { describe, expect, it } from "vitest";
import { CALENDAR_LANDING, CALENDAR_SIGN_IN, shouldRedirectCalendarEntry } from "../app/(product)/mailbox/calendar-entry";
import { CALENDAR_ROUTE, continuationOf } from "../app/(product)/login/continuation";

describe("calendar entry", () => {
  it("sends an anonymous managed-cloud calendar entry to the ohcal page", () => {
    expect(shouldRedirectCalendarEntry({ managedCloud: true, fragment: "#/cal", owner: null })).toBe(true);
    expect(shouldRedirectCalendarEntry({ managedCloud: true, fragment: "#/cal/week", owner: null })).toBe(true);
    expect(CALENDAR_LANDING).toBe("https://ohmail.app/ohcal");
  });

  it("keeps signed-in, self-hosted, and non-calendar entries in the app", () => {
    expect(shouldRedirectCalendarEntry({ managedCloud: true, fragment: "#/cal", owner: "account" })).toBe(false);
    expect(shouldRedirectCalendarEntry({ managedCloud: false, fragment: "#/cal", owner: null })).toBe(false);
    expect(shouldRedirectCalendarEntry({ managedCloud: true, fragment: "#/ohbox", owner: null })).toBe(false);
  });

  it("names the calendar continuation used by the landing sign-in link", () => {
    expect(CALENDAR_SIGN_IN).toBe("https://ohmail.app/login?next=cal");
    expect(continuationOf("cal")).toBe(CALENDAR_ROUTE);
  });
});
