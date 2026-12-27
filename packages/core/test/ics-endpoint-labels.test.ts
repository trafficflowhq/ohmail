import { describe, it, expect } from "vitest";
import { formatIcsWhen, parseIcsDate } from "../src/ics.js";

/**
 * A travel invitation: the same zone label must stay beside the arrival time it names, not be
 * printed once at the end of the line — "09:00 (London local time) – 12:00 (Paris local time)".
 */

const opts = { locale: "en", zone: "UTC", allDay: "All day" };

const at = (value: string, tzid: string) => {
  const t = parseIcsDate(value, tzid, null);
  expect(t, `${tzid} time was not parsed`).not.toBeNull();
  return t!;
};

describe("the endpoint labels on the when-line", () => {
  it("a same-day trip keeps each city beside its own time", () => {
    const when = formatIcsWhen(at("20260715T090000", "London local time"), at("20260715T120000", "Paris local time"), opts);
    expect(when).toBe("Wed 15 Jul 2026 · 09:00 (London local time) – 12:00 (Paris local time)");
  });

  it("a trip across days carries each label beside its own time", () => {
    const when = formatIcsWhen(at("20260715T090000", "London local time"), at("20260716T120000", "Paris local time"), opts);
    expect(when).toBe("Wed 15 Jul 2026, 09:00 (London local time) – Thu 16 Jul 2026, 12:00 (Paris local time)");
  });

  it("two equal labels stay one suffix at the end of the line", () => {
    const when = formatIcsWhen(at("20260715T090000", "London local time"), at("20260715T120000", "London local time"), opts);
    expect(when).toBe("Wed 15 Jul 2026 · 09:00 – 12:00 (London local time)");
  });
});