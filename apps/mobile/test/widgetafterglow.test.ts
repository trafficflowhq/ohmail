/**
 * A tapped widget's destination is already in the queue when an older saved launch URL reaches the router at startup.
 * The older link must fall to the root without opening again, and the same link tapped warm must still land at once.
 */
import { redirectSystemPath } from "../app/+native-intent";
import { describe, expect, it } from "vitest";
import {
  captureInitialWidgetLink,
  hasCalendarWidgetLink,
  hasMailWidgetLink,
  watchMailWidgetLinks,
  watchWidgetLinks,
} from "../src/calendar/opened";

const generation = "11111111-1111-1111-1111-111111111111";

describe("a restored older widget link cannot reopen the tapped destination", () => {
  it("falls the older saved links to the root and keeps the tapped ones", () => {
    const mail: string[] = [];
    const days: string[] = [];
    const stopMail = watchMailWidgetLinks((next) => {
      mail.push(next.action);
    });
    const stopDays = watchWidgetLinks((next) => {
      days.push(next);
    });
    try {
      expect(captureInitialWidgetLink("ohmail://mail-widget/" + generation + "/r1")).toBe(true);
      expect(captureInitialWidgetLink("ohcal://calendar-widget/" + generation + "/d2026-12-28")).toBe(true);
      expect(mail).toEqual(["r1"]);
      expect(days).toEqual([generation + "/d2026-12-28"]);
      // Both were delivered at once, so nothing is outstanding: the older links must still fall.
      expect(hasMailWidgetLink()).toBe(false);
      expect(hasCalendarWidgetLink()).toBe(false);
      expect(redirectSystemPath({ path: "ohmail://mail-widget/" + generation + "/r0", initial: true })).toBe("/");
      expect(redirectSystemPath({ path: "ohcal://calendar-widget/" + generation + "/d2026-12-27", initial: true })).toBe("/");
      expect(mail).toEqual(["r1"]);
      expect(days).toEqual([generation + "/d2026-12-28"]);
    } finally {
      stopMail();
      stopDays();
    }
  });

  it("lands the same links once each when they arrive as warm taps", () => {
    const mail: string[] = [];
    const days: string[] = [];
    const stopMail = watchMailWidgetLinks((next) => {
      mail.push(next.action);
    });
    const stopDays = watchWidgetLinks((next) => {
      days.push(next);
    });
    try {
      expect(redirectSystemPath({ path: "ohmail://mail-widget/" + generation + "/r0", initial: false })).toBe("");
      expect(redirectSystemPath({ path: "ohcal://calendar-widget/" + generation + "/d2026-12-27", initial: false })).toBe("");
      expect(mail).toEqual(["r0"]);
      expect(days).toEqual([generation + "/d2026-12-27"]);
    } finally {
      stopMail();
      stopDays();
    }
  });
});