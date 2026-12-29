/**
 * "um 1 Uhr mittags" and "um 2:30 Uhr mittags" name the afternoon; "um 11:30 Uhr mittags" stays 11:30.
 */
import { describe, expect, it } from "vitest";
import { readFound } from "@ohmail/cal-core/found/rules";
import type { FoundLanguage, FoundReading } from "@ohmail/cal-core/found/types";
import { intlZones } from "@ohmail/cal-core/time/zones";
import { NOW, SENT } from "./corpus/letters.js";
import { at } from "./support.js";

const zones = intlZones();

const read = (language: FoundLanguage, body: string): FoundReading =>
  readFound(
    { subject: "", body, sentAt: { kind: "instant", epochMs: at(SENT) }, language, place: "ohbox" },
    { zone: "Europe/Zurich", now: { kind: "instant", epochMs: at(NOW) }, zones },
  );

const CASES: readonly (readonly [string, string])[] = [
  ["Freitag um 1 Uhr mittags", "2026-11-13T13:00"],
  ["Freitag um 2:30 Uhr mittags", "2026-11-13T14:30"],
  ["Freitag um 11:30 Uhr mittags", "2026-11-13T11:30"],
];

describe("the lunch hour word", () => {
  for (const [body, key] of CASES) {
    it(`${body}`, () => {
      expect(read("de", body).findings[0]?.key).toBe(key);
    });
  }
});
