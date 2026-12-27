/**
 * A reply head wrapped over three lines goes whole, so the appointment above it survives; a head
 * that stands on its own lines still speaks for itself.
 */
import { describe, expect, it } from "vitest";
import { readFound } from "../src/found/rules.js";
import { foundLetterText } from "../src/found/text.js";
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

describe("a reply head wrapped over three lines", () => {
  it("keeps the appointment above a dated head wrapped over three lines", () => {
    const body = ["Meet Friday at 15:00", "On Sat, 14 Nov 2026 at 19:30,", "Lea Test", ADDRESS, "> hello"];
    expect(keys(body.join("\n"))).toEqual(["2026-11-13T15:00"]);
  });

  it("offers nothing once the wrapped head is whole and nothing else is said", () => {
    const body = ["On Sat, 14 Nov 2026 at 19:30,", "Lea Test", ADDRESS, "> hello"];
    expect(keys(body.join("\n"))).toEqual([]);
  });

  it("keeps an appointment above a name line that is no dated head", () => {
    const body = ["On Saturday at 19:30", "Lea Test", ADDRESS, "> hello"];
    expect(keys(body.join("\n"))).toEqual(["2026-11-14T19:30"]);
  });

  it("keeps the appointment when the head is separated from its name", () => {
    const body = ["On Sat, 14 Nov 2026 at 19:30,", "> old", "Lea Test", ADDRESS, "> hello"];
    expect(keys(body.join("\n"))).toEqual(["2026-11-14T19:30"]);
  });

  it("keeps what a person wrote themselves after On Sat", () => {
    const body = ["On Sat, meet us at 19:30,", "bring snacks", ADDRESS, "> hello"];
    const text = foundLetterText({ subject: "", body: body.join("\n") } as Parameters<
      typeof foundLetterText
    >[0]);
    expect(text).toContain("On Sat, meet us at 19:30,");
  });

  it("reads the month before the day too", () => {
    const body = ["Meet Friday at 15:00", "On Sat, Nov 14, 2026 at 19:30,", "Lea Test", ADDRESS, "> hello"];
    expect(keys(body.join("\n"))).toEqual(["2026-11-13T15:00"]);
  });
});
