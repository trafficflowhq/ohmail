/** @vitest-environment jsdom */
/**
 * The second clock reads its hours from a day the week actually shows: with weekends hidden on a Sunday anchor, the
 * displayed days are Monday to Friday and their offset, not Sunday's, is what the second zone must read.
 */
import { afterEach, expect, it } from "vitest";
import { cleanup } from "@testing-library/react";
import { WeekView } from "../../src/week/index.js";
import { PLANS, SETTINGS, date, mountView } from "../support/time-views.js";

const anchor = date(2026, 3, 29);
const settings = { ...SETTINGS, weekStart: 0, weekends: false, secondZone: "UTC" };

afterEach(() => cleanup());

/** The nine-th line of the hour scale, read in the second zone. */
function secondLine(container: HTMLElement): string {
  return container.querySelectorAll(".oh-tg-hr[data-second]")[9]!.textContent ?? "";
}

it("the desktop week on a Sunday anchor reads the second clock from a day it shows", () => {
  const view = mountView(WeekView, { anchor, settings });
  expect(secondLine(view.container)).toBe("08:00");
});

it("the phone keeps Sunday alone and its own reading", () => {
  const view = mountView(WeekView, { anchor, settings, plan: PLANS.phone });
  view.rerender({ plan: PLANS.phone });
  expect(secondLine(view.container)).toBe("07:00");
});
