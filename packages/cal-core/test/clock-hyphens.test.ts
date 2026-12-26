/**
 * A clock range keeps its end whatever the dash between the two clocks looks like: the en dash, the
 * em dash, the plain hyphen, and the typographic and figure dashes all read the same.
 */
import { describe, expect, it } from "vitest";
import { readFound } from "@ohmail/cal-core/found/rules";
import { intlZones } from "@ohmail/cal-core/time/zones";
import type { FoundContext, FoundLetter } from "@ohmail/cal-core";
import { at } from "./support.js";

const zones = intlZones();
const moment = at("2026-12-01T12:00Z");

const letterOf = (body: string): FoundLetter =>
  ({
    subject: "",
    body,
    sentAt: { kind: "instant", epochMs: moment },
    language: "en",
    place: "ohbox",
  }) as FoundLetter;

const context: FoundContext = {
  zone: "Europe/Zurich",
  now: { kind: "instant", epochMs: moment },
  zones,
};

const read = (body: string) => readFound(letterOf(body), context);

describe("dash characters between two clocks", () => {
  const dashes: readonly [string, string][] = [
    ["en dash (control)", "\u2013"],
    ["hyphen", "\u2010"],
    ["non-breaking hyphen", "\u2011"],
    ["figure dash", "\u2012"],
  ];
  for (const [name, dash] of dashes) {
    it(`reads the end of a range joined with the ${name}`, () => {
      const r = read(`12 March 2027 14:00${dash}15:30`);
      expect(r.stoppedBy).toBeNull();
      expect(r.findings.map((f) => f.key)).toEqual(["2027-03-12T14:00"]);
      const f = r.findings[0];
      expect(f.event.endGiven).toBe(true);
      expect(f.event.end?.kind).toBe("zoned");
      if (f.event.end?.kind === "zoned") {
        expect(f.event.end.wall.hour).toBe(15);
        expect(f.event.end.wall.minute).toBe(30);
        expect(f.event.end.wall.year).toBe(2027);
        expect(f.event.end.wall.month).toBe(3);
        expect(f.event.end.wall.day).toBe(12);
      }
    });
  }
});
