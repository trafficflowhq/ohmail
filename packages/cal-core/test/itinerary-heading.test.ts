/**
 * A personal heading a writer typed themselves — "What I wrote down:", "Here is the itinerary I
 * rewrote:" — stands before their own appointment and must not be taken for a mail head. Only a
 * wrapped attribution ("Lea wrote:") ends the kept lines.
 */
import { describe, expect, it } from "vitest";
import { readFound } from "../src/found/rules.js";
import { intlZones } from "../src/time/zones.js";

const zones = intlZones();

const read = (language: "en" | "de", body: string) =>
  readFound(
    {
      subject: "",
      body,
      sentAt: { kind: "instant", epochMs: Date.parse("2026-11-10T08:00:00Z") },
      language,
      place: "ohbox",
    },
    { zone: "Europe/Zurich", now: { kind: "instant", epochMs: Date.parse("2026-11-10T09:00:00Z") }, zones },
  );

const keys = (language: "en" | "de", body: string) => read(language, body).findings.map((f) => f.key);

describe("the appointment below a heading the writer typed", () => {
  it("keeps the appointment below a personal heading about writing", () => {
    expect(keys("en", "What I wrote down:\nOn Saturday at 19:30")).toEqual(["2026-11-14T19:30"]);
  });

  it("keeps the appointment below a personal heading about rewriting", () => {
    expect(keys("en", "Here is the itinerary I rewrote:\nOn Saturday at 19:30")).toEqual([
      "2026-11-14T19:30",
    ]);
  });

  it("finds nothing below an attribution that ends in wrote:", () => {
    expect(keys("en", "Lea wrote:\nOn Saturday at 19:30")).toEqual([]);
  });

  it.each([
    "Lea wrote :",
    "On Monday Lea wrote (from the phone):",
    "On Monday\nLea wrote (from the phone):",
    "On Monday Lea wrote from her phone:",
  ])("finds nothing below the reply head %j", (head) => {
    expect(keys("en", `${head}\nOn Saturday at 19:30`)).toEqual([]);
  });
});
