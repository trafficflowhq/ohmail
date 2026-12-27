/**
 * The widget's local minutes. This test does not run Android: it reads the Kotlin source of eventTime as a
 * contract and simulates its whole-hour decision in JavaScript, in the same spirit as the module's source
 * contract. A timezone whose offset leaves fractional minutes at the event instant (Kolkata +330, Kathmandu
 * +345) must keep the minute pattern; only a whole local hour may drop to the hour skeleton.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SOURCE = fileURLToPath(
  new URL("../modules/ohmail-calendar/android/src/main/java/app/ohmail/calendar/CalendarWidgets.kt", import.meta.url),
);
/** The Kotlin without its comments, so what is asserted is what the code does. */
const code = readFileSync(SOURCE, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const eventTime = code.slice(code.indexOf("private fun eventTime"), code.indexOf("private fun label"));

// The whole-hour condition, capturing its dividend, so the choice is simulated exactly as the source spells it.
const condition = /pattern\.contains\('a'\)\s*&&\s*([\s\S]+?)\s*%\s*3_600_000\s*==\s*0L/.exec(eventTime);

const HOUR = 3_600_000;
const AT = Date.UTC(2026, 11, 27, 4);

function patternFor(offsetMinutes: number): { pattern: string; minutes: number } {
  expect(condition).not.toBeNull();
  const dividend = condition![1]!.replace(/\s+/g, "");
  const withOffset = dividend.includes("zone.getOffset(at)");
  const value = withOffset ? AT + offsetMinutes * 60_000 : AT;
  const minutes = value % HOUR;
  return { pattern: minutes === 0 ? "j" : "jm", minutes: minutes / 60_000 };
}

describe("the widget keeps the local minutes", () => {
  it("keeps jm where the offset leaves fractional minutes, Kolkata and Kathmandu", () => {
    expect(patternFor(330)).toEqual({ pattern: "jm", minutes: 30 });
    expect(patternFor(345)).toEqual({ pattern: "jm", minutes: 45 });
  });

  it("still selects j at a whole local hour, and stamps the original instant", () => {
    expect(condition![0]).toContain("pattern.contains('a')");
    expect(patternFor(60).pattern).toBe("j");
    expect(eventTime).toContain("stamp(at,");
  });
});