/**
 * A feed may repeat its interval lines. The first usable one in order wins: an earlier unusable line
 * must not hide a later good one, and the older line must not win over a usable one.
 */
import { describe, expect, it } from "vitest";
import { calendarInfo, readCalendar } from "../src/ical/calendar.js";
import { parseDuration } from "../src/ical/values.js";
import { DEFAULT_LIMITS } from "../src/limits.js";

const info = (body: string) => {
  const text = `BEGIN:VCALENDAR\r\nVERSION:2.0\r\n${body}\r\nEND:VCALENDAR\r\n`;
  const result = readCalendar(text, DEFAULT_LIMITS);
  if (!result.ok) throw new Error(`not read: ${result.reason}`);
  return calendarInfo(result.calendar);
};

const twoHours = parseDuration(`PT${2}H`)!;
const sixHours = parseDuration(`PT${6}H`)!;

describe("a feed that repeats its interval lines", () => {
  it("takes the second interval line when the first is no duration", () => {
    const result = info(`REFRESH-INTERVAL:soon\r\nREFRESH-INTERVAL:PT${2}H\r\nX-PUBLISHED-TTL:PT${12}H`);
    expect(result.refreshInterval).toEqual(twoHours);
  });

  it("takes the second older line when the first is negative", () => {
    const result = info(`X-PUBLISHED-TTL:-PT${1}H\r\nX-PUBLISHED-TTL:PT${2}H`);
    expect(result.refreshInterval).toEqual(twoHours);
  });

  it("keeps the first interval line when both are usable", () => {
    const result = info(`REFRESH-INTERVAL:PT${6}H\r\nREFRESH-INTERVAL:PT${2}H`);
    expect(result.refreshInterval).toEqual(sixHours);
  });
});
