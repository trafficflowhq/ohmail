/**
 * THE ROUTER'S INITIAL PATH IS A SAVED LAUNCH URL, and after an Android restore it can be older than what the widget
 * queue already holds: the newer destination must survive the older one's delivery, and a warm tap still lands at once.
 */
import { redirectSystemPath } from "../app/+native-intent";
import { describe, expect, it } from "vitest";
import { captureInitialWidgetLink, watchMailWidgetLinks, watchWidgetLinks } from "../src/calendar/opened";

const generation = "11111111-1111-1111-1111-111111111111";

describe("the router keeps the widget queue's current destination while Android restores the app", () => {
  it("falls the older saved calendar launch to the root and keeps the newer destination", () => {
    expect(captureInitialWidgetLink("ohcal://calendar-widget/" + generation + "/d2026-12-28")).toBe(true);
    // The router's initial delivery runs before the surface watches, as at a cold start.
    expect(redirectSystemPath({ path: "ohcal://calendar-widget/" + generation + "/d2026-12-27", initial: true })).toBe("/");
    const opened: string[] = [];
    const stop = watchWidgetLinks((next) => {
      opened.push(next);
    });
    try {
      expect(opened).toEqual([generation + "/d2026-12-28"]);
      // A warm tap is delivered at once, after the one it displaced.
      expect(redirectSystemPath({ path: "ohcal://calendar-widget/" + generation + "/d2026-12-27", initial: false })).toBe("");
      expect(opened).toEqual([generation + "/d2026-12-28", generation + "/d2026-12-27"]);
    } finally {
      stop();
    }
  });

  it("falls the older saved mail launch to the root and keeps the newer destination", () => {
    expect(captureInitialWidgetLink("ohmail://mail-widget/" + generation + "/r1")).toBe(true);
    expect(redirectSystemPath({ path: "ohmail://mail-widget/" + generation + "/r0", initial: true })).toBe("/");
    const opened: { generation: string; action: string }[] = [];
    const stop = watchMailWidgetLinks((next) => {
      opened.push(next);
    });
    try {
      expect(opened).toEqual([{ generation, action: "r1" }]);
    } finally {
      stop();
    }
  });
});