/**
 * The line count is skipped when the parts count shows the text is within both ceilings: a complete
 * parts count includes every logical line, and a count stopped at its ceiling can still be over the
 * line ceiling, so the lines are counted whenever either ceiling looks broken.
 */
import { expect, it, vi } from "vitest";
import { parseComponents } from "../src/ical/component.js";
import { countLines } from "../src/ical/lines.js";
import { DEFAULT_LIMITS } from "../src/limits.js";

vi.mock("../src/ical/lines.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/ical/lines.js")>();
  return { ...actual, countLines: vi.fn(actual.countLines) };
});

const calendar = ["BEGIN:VCALENDAR", "X-NOTE;LANGUAGE=en:Board", " meeting", "END:VCALENDAR", ""].join(
  "\r\n",
);

it("parses within both ceilings without counting lines", () => {
  vi.mocked(countLines).mockClear();
  const result = parseComponents(calendar, { ...DEFAULT_LIMITS, maxLines: 4, maxParts: 4 });
  expect(result.ok).toBe(true);
  expect(countLines).not.toHaveBeenCalled();
});

it("refuses past the line ceiling even when the parts count stopped early", () => {
  vi.mocked(countLines).mockClear();
  const result = parseComponents(calendar, { ...DEFAULT_LIMITS, maxLines: 2, maxParts: 1 });
  expect(result).toEqual({ ok: false, reason: "too_many_lines" });
});

it("refuses past the parts ceiling when the lines fit", () => {
  vi.mocked(countLines).mockClear();
  const result = parseComponents(calendar, { ...DEFAULT_LIMITS, maxLines: 4, maxParts: 3 });
  expect(result).toEqual({ ok: false, reason: "too_many_parts" });
});
