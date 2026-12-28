/**
 * An answer's end must be supported by the words themselves: a lone time may not borrow an end
 * from another reading, and one range's end may not be lent to another range.
 */
import { describe, expect, it } from "vitest";
import { checkFoundAnswer } from "@ohmail/cal-core/found/model";
import { readFound } from "@ohmail/cal-core/found/rules";
import type { FoundContext, FoundReading } from "@ohmail/cal-core/found/types";
import { intlZones } from "@ohmail/cal-core/time/zones";
import { NOW, SENT } from "./corpus/letters.js";
import { at } from "./support.js";

const context: FoundContext = {
  zone: "Europe/Zurich",
  now: { kind: "instant", epochMs: at(NOW) },
  zones: intlZones(),
};

function checked(words: string, start: string, end: string) {
  const reading: FoundReading = readFound(
    {
      subject: "Lunch",
      body: `Lunch ${words}?`,
      sentAt: { kind: "instant", epochMs: at(SENT) },
      language: "en",
      place: "ohbox",
    },
    context,
  );
  const check = checkFoundAnswer({ found: true, words, day: "2026-11-15", start, end }, reading, context);
  expect(check.ok).toBe(true);
  if (!check.ok) throw new Error(`dropped: ${check.dropped}`);
  return check.finding.event;
}

describe("an end the words do not give", () => {
  it("keeps a lone time to the default length, not an end from another reading", () => {
    const event = checked("next Sunday at 8:30", "08:30", "20:30");
    expect(event.endGiven).toBe(false);
    expect([event.end.wall.hour, event.end.wall.minute]).toEqual([9, 30]);
  });

  it("does not lend one range's end to another", () => {
    const event = checked("next Sunday from 12:00 to 13:30 or 14:00 to 14:30", "12:00", "14:30");
    expect(event.endGiven).toBe(false);
    expect([event.end.wall.hour, event.end.wall.minute]).toEqual([13, 0]);
  });

  it("takes no other time written beside a range as that range's end", () => {
    const event = checked("next Sunday from 12:00 to 13:30 or at 14:00", "12:00", "14:00");
    expect(event.endGiven).toBe(false);
  });

  it("still keeps a range's own end", () => {
    const event = checked("next Sunday from 12:00 to 13:30 or 14:00 to 14:30", "12:00", "13:30");
    expect(event.endGiven).toBe(true);
    expect([event.end.wall.hour, event.end.wall.minute]).toEqual([13, 30]);
  });
});
