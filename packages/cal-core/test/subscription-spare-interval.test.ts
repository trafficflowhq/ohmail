/**
 * A subscription's suggested ask interval: REFRESH-INTERVAL first, and when it is missing, malformed,
 * negative or says no time at all, the older X-PUBLISHED-TTL line stands in. A usable REFRESH-INTERVAL
 * is kept even when the older line is shorter.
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
const twelveHours = parseDuration(`PT${12}H`)!;

describe("a subscription's suggested interval falls back to the older line", () => {
  it("takes the older line when the interval line is no duration", () => {
    expect(info(`REFRESH-INTERVAL:soon\r\nX-PUBLISHED-TTL:PT${2}H`).refreshInterval).toEqual(twoHours);
  });

  it("takes it when the interval is a negative length", () => {
    expect(info(`REFRESH-INTERVAL:-PT${1}H\r\nX-PUBLISHED-TTL:PT${2}H`).refreshInterval).toEqual(twoHours);
  });

  it("takes it when the interval says no time at all", () => {
    expect(info(`REFRESH-INTERVAL:PT${0}S\r\nX-PUBLISHED-TTL:PT${2}H`).refreshInterval).toEqual(twoHours);
  });

  it("keeps a usable interval even when the older line is shorter", () => {
    expect(info(`REFRESH-INTERVAL:PT${12}H\r\nX-PUBLISHED-TTL:PT${2}H`).refreshInterval).toEqual(twelveHours);
  });

  it("keeps the old reading when no line gives a usable interval", () => {
    expect(info(`REFRESH-INTERVAL:PT${0}S`).refreshInterval).toEqual(parseDuration(`PT${0}S`));
    expect(info(`REFRESH-INTERVAL:-PT${1}H\r\nX-PUBLISHED-TTL:soon`).refreshInterval).toBeNull();
  });
});
