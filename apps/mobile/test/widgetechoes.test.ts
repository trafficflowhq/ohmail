/**
 * A stale router startup the queue already ignores must not displace the last accepted destination,
 * or the next restored open pulls the person back to the stale place.
 */
import { describe, expect, it } from "vitest";
import {
  captureInitialWidgetLink,
  captureWidgetLink,
  watchMailWidgetLinks,
  watchWidgetLinks,
} from "../src/calendar/opened";

const generation = "11111111-1111-1111-1111-111111111111";

describe("an ignored stale startup link does not reopen", () => {
  it("keeps the tapped mail place and still lands a warm tap of the same link", () => {
    const mail: string[] = [];
    const stopMail = watchMailWidgetLinks((next) => {
      mail.push(next.action);
    });
    try {
      const tapped = "ohmail://mail-widget/" + generation + "/r1";
      const stale = "ohmail://mail-widget/" + generation + "/r0";
      expect(captureInitialWidgetLink(tapped)).toBe(true);
      expect(captureWidgetLink(stale, true)).toBe(true);
      expect(captureInitialWidgetLink(tapped)).toBe(true);
      expect(mail).toEqual(["r1"]);
      expect(captureWidgetLink(tapped, false)).toBe(true);
      expect(mail).toEqual(["r1", "r1"]);
    } finally {
      stopMail();
    }
  });

  it("keeps the tapped calendar place and still lands a warm tap of the same link", () => {
    const days: string[] = [];
    const stopDays = watchWidgetLinks((next) => {
      days.push(next);
    });
    try {
      const tapped = "ohcal://calendar-widget/" + generation + "/d2026-12-28";
      const stale = "ohcal://calendar-widget/" + generation + "/d2026-12-27";
      expect(captureInitialWidgetLink(tapped)).toBe(true);
      expect(captureWidgetLink(stale, true)).toBe(true);
      expect(captureInitialWidgetLink(tapped)).toBe(true);
      expect(days).toEqual([generation + "/d2026-12-28"]);
      expect(captureWidgetLink(tapped, false)).toBe(true);
      expect(days).toEqual([generation + "/d2026-12-28", generation + "/d2026-12-28"]);
    } finally {
      stopDays();
    }
  });
});