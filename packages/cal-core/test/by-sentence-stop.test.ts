/**
 * A sentence ending in "by" sets the deadline marker; it must not bind to a date in the next
 * sentence when the "by" sentence ended with punctuation. A bare line break keeps the binding.
 */
import { describe, expect, it } from "vitest";
import { readFound } from "@ohmail/cal-core/found/rules";
import type { FoundReading } from "@ohmail/cal-core/found/types";
import { intlZones } from "@ohmail/cal-core/time/zones";
import { NOW, SENT } from "./corpus/letters.js";
import { at } from "./support.js";

const zones = intlZones();

const read = (body: string): FoundReading =>
  readFound(
    { subject: "", body, sentAt: { kind: "instant", epochMs: at(SENT) }, language: "en", place: "ohbox" },
    { zone: "Europe/Zurich", now: { kind: "instant", epochMs: at(NOW) }, zones },
  );

const INVITES = [
  "Please drop by! 21 Nov at 19:30",
  "Can you stop by? 21 Nov at 19:30",
  "Come by. 21 Nov at 19:30",
] as const;

describe("a sentence ending in by, stopped by punctuation", () => {
  for (const sentence of INVITES) {
    it(`finds the date after "${sentence}"`, () => {
      expect(read(sentence).findings.map((f) => f.key)).toEqual(["2026-11-21T19:30"]);
    });
  }

  it("holds a deadline across a stop only while the sentence runs on", () => {
    const inline = read("Reply by 21 Nov at 19:30");
    expect(inline.findings).toHaveLength(0);
    expect(inline.notOffered[0]?.why).toBe("due");
    const wrapped = read("Reply by\n21 Nov at 19:30");
    expect(wrapped.findings).toHaveLength(0);
    expect(wrapped.notOffered[0]?.why).toBe("due");
  });
});
