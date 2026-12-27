/**
 * Apostrophes and a middle initial in a wrapped name line still join the head around them, so the
 * person's Friday meeting survives the wrap.
 */
import { describe, expect, it } from "vitest";
import { readFound } from "../src/found/rules.js";
import { intlZones } from "../src/time/zones.js";

const zones = intlZones();

const read = (body: string) =>
  readFound(
    {
      subject: "",
      body,
      sentAt: { kind: "instant", epochMs: Date.parse("2026-11-10T08:00:00Z") },
      language: "en",
      place: "ohbox",
    },
    { zone: "Europe/Zurich", now: { kind: "instant", epochMs: Date.parse("2026-11-10T09:00:00Z") }, zones },
  );

const keys = (body: string) => read(body).findings.map((f) => f.key);

const ADDRESS = "<lea@example.invalid> wrote:";

const wrapped = (name: string) =>
  ["Meet Friday at 15:00", "On Sat, 14 Nov 2026 at 19:30,", name, ADDRESS].join("\n");

describe("a wrapped reply whose name carries apostrophes or an initial", () => {
  it("keeps Friday's meeting above a name with a curly apostrophe", () => {
    expect(keys(wrapped("Lea O’Neil"))).toEqual(["2026-11-13T15:00"]);
  });

  it("keeps Friday's meeting above a name with a straight apostrophe", () => {
    expect(keys(wrapped("Lea O'Neil"))).toEqual(["2026-11-13T15:00"]);
  });

  it("keeps Friday's meeting above a name with a middle initial", () => {
    expect(keys(wrapped("Lea B."))).toEqual(["2026-11-13T15:00"]);
  });

  it("still keeps Friday's meeting above a hyphenated name", () => {
    expect(keys(wrapped("Anne-Marie"))).toEqual(["2026-11-13T15:00"]);
  });
});
