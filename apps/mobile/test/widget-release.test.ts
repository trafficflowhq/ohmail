import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const plugin = require("../plugins/calendar-native.js");
const variants = require("../variants.json");

describe("the release widget pickers", () => {
  it("registers the four calendar views for the calendar app", () => {
    const manifest = { manifest: { application: [{ $: { "android:name": ".MainApplication" } }] } };
    const app = plugin.calendarManifest(manifest, variants.ohcal).manifest.application[0];
    expect(app.receiver.map((receiver: { $: Record<string, string> }) => receiver.$["android:name"])).toEqual([
      "app.ohmail.calendar.CalendarWidgetNext", "app.ohmail.calendar.CalendarWidgetMonth",
      "app.ohmail.calendar.CalendarWidgetToday", "app.ohmail.calendar.CalendarWidgetWeek",
    ]);
    expect(plugin.carriesWidget(variants.ohcal)).toBe(true);
  });

  it("gives the mail app its own widget group", () => {
    expect(plugin.calendarEntitlements({}, variants.ohmail)).toEqual({
      "com.apple.security.application-groups": ["group.app.ohmail"],
    });
  });
});
