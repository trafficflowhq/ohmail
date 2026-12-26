import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/app-logic/calendar";
import type { Text } from "../../src/text/index.js";
import { calendarInterval } from "../../src/calendar/event-words.js";

const zones = intlZones();
const TODAY = "2026-09-05";

const t: Text = Object.assign(
  (key: string, values?: Record<string, unknown>) =>
    key === "atTime" ? `${values?.day}, ${values?.time}` : `${values?.first} – ${values?.last}`,
  { rich: () => null, has: () => true },
);

const at = (iso: string) => ({ kind: "instant" as const, epochMs: Date.parse(iso) });

function meetingEndingAt(theEnd: string) {
  return {
    start: at("2026-09-06T02:00:00Z"),
    end: at(theEnd),
    ref: { event: "one", occurrence: null, day: TODAY },
  };
}

describe("the card's interval when the next day starts at one", () => {
  it("shows the true clock of the end at the interval's last day", () => {
    const when = calendarInterval(
      meetingEndingAt("2026-09-06T04:00:00Z"),
      "America/Santiago",
      zones,
      TODAY,
      "en",
      t,
    );
    expect(when).toBe("Sat 5 Sep, 22:00 – Sun 6 Sep, 01:00");
  });

  it("keeps a minute past the top of the hour", () => {
    const when = calendarInterval(
      meetingEndingAt("2026-09-06T04:01:00Z"),
      "America/Santiago",
      zones,
      TODAY,
      "en",
      t,
    );
    expect(when).toBe("Sat 5 Sep, 22:00 – Sun 6 Sep, 01:01");
  });
});
