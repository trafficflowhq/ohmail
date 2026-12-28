/** @vitest-environment jsdom */
/**
 * The unknown-zone line counts the events the week actually draws: a Saturday appointment leaves a weekday-only
 * desktop week and a compact phone's single Wednesday, so neither may report an unknown zone.
 */
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { WeekView } from "../../src/week/index.js";
import { PLANS, SETTINGS, at, date, event, mountView } from "../support/time-views.js";

afterEach(cleanup);

describe("the week counts unknown time zones only for what it draws", () => {
  it("says nothing while the appointment lies outside the shown days, and everything once it is drawn", () => {
    const view = mountView(WeekView, {
      anchor: date(2026, 11, 18),
      events: [event("Atlantis", at(2026, 11, 21, 9), at(2026, 11, 21, 10), { zoneUnknown: true })],
      settings: { ...SETTINGS, weekends: false },
    });
    // Weekday-only desktop week: Saturday is not shown.
    expect(screen.queryByRole("button", { name: /Atlantis/ })).toBeNull();
    expect(screen.queryByText(/unknown time zone/)).toBeNull();

    // Compact phone: the Wednesday alone is shown.
    view.rerender({ plan: PLANS.phone, settings: SETTINGS });
    expect(screen.queryByRole("button", { name: /Atlantis/ })).toBeNull();
    expect(screen.queryByText(/unknown time zone/)).toBeNull();

    // Full desktop week: the Saturday block is drawn, and the line follows it.
    view.rerender({ plan: PLANS.desktop, settings: SETTINGS });
    expect(screen.getByRole("button", { name: /Atlantis/ })).toBeTruthy();
    expect(screen.getByText(/1 event has an unknown time zone/)).toBeTruthy();
  });
});
