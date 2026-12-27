/**
 * A fresh meeting above a quote stays attached to the attribution when a skipped quote line
 * separated the meeting from the name: the one-line lookback counts consecutive kept body lines.
 */
import { describe, expect, it } from "vitest";
import { readFound } from "../src/found/rules.js";
import { intlZones } from "../src/time/zones.js";

const ZURICH = "Europe/Zurich";
/** One instant for the letter's date and the reading's. */
const MOMENT = { kind: "instant", epochMs: Date.parse("2026-12-01T12:00:00Z") } as const;

const context = {
  zone: ZURICH,
  now: MOMENT,
  zones: intlZones(),
};

const letterOf = (body: string) => ({
  subject: "",
  body,
  sentAt: MOMENT,
  language: "en" as const,
  place: "ohbox" as const,
});

const keys = (body: string) => readFound(letterOf(body), context).findings.map((f) => f.key);

describe("a meeting kept above a separated attribution", () => {
  it("keeps the meeting when a skipped quote sits between the meeting and the name", () => {
    const body = ["On 12 March 2027 at 15:30", "> older", "Lea wrote:"].join("\n");
    expect(keys(body)).toEqual(["2027-03-12T15:30"]);
  });

  it("offers nothing when the name stands directly under the meeting", () => {
    const body = ["On 12 March 2027 at 15:30", "Lea wrote:"].join("\n");
    expect(keys(body)).toEqual([]);
  });
});
