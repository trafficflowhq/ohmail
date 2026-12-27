/**
 * A wrapped head whose name carries accents or a hyphen still joins the lines around it, so the
 * person's Friday meeting survives and the quoted head's own date stays out.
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

describe("a wrapped reply naming a person with marks or a hyphen", () => {
  it("offers nothing for a wrapped head over a name with marks", () => {
    const body = ["On Sat, 14 Nov 2026 at 19:30,", "Zoë Müller", ADDRESS];
    expect(keys(body.join("\n"))).toEqual([]);
  });

  it("keeps Friday's meeting above a name with marks and a hyphen", () => {
    const body = ["Meet Friday at 15:00", "On Sat, 14 Nov 2026 at 19:30,", "Anne-Marie", ADDRESS];
    expect(keys(body.join("\n"))).toEqual(["2026-11-13T15:00"]);
  });

  it("keeps Friday's meeting above the plain name too", () => {
    const body = ["Meet Friday at 15:00", "On Sat, 14 Nov 2026 at 19:30,", "Lea Test", ADDRESS];
    expect(keys(body.join("\n"))).toEqual(["2026-11-13T15:00"]);
  });
});
