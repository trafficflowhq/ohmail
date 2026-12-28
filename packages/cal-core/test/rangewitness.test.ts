/**
 * A meeting announced once and detailed below with its full hours: the survivor carrying the range
 * must win, so the stated end stands instead of the default length.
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
    {
      zone: "Europe/Zurich",
      now: { kind: "instant", epochMs: Date.parse("2026-11-10T09:00:00Z") },
      zones,
    },
  );

describe("a meeting repeated with its full hours", () => {
  it("keeps the end from the sentence with the range", () => {
    const r = read("Meeting Friday at 15:30.\nFriday 15:30–17:30");
    expect(r.findings).toHaveLength(1);
    const f = r.findings[0]!;
    expect(f.key).toBe("2026-11-13T15:30");
    expect(f.event.endGiven).toBe(true);
    const end = f.event.end;
    if (end === null || end.kind !== "zoned") throw new Error("no end");
    expect(end.wall.hour).toBe(17);
    expect(end.wall.minute).toBe(30);
    const last = f.words[f.words.length - 1]!;
    expect(r.text.slice(last.start, last.end)).toBe("15:30–17:30");
  });

  it("keeps the first choice when the starts differ", () => {
    const r = read("Meeting Friday at 15:30.\nFriday 16:30–17:30");
    expect(r.findings).toHaveLength(1);
    const f = r.findings[0]!;
    expect(f.key).toBe("2026-11-13T15:30");
    expect(f.event.endGiven).toBe(false);
    const end = f.event.end;
    if (end === null || end.kind !== "zoned") throw new Error("no end");
    expect(end.wall.hour).toBe(16);
    expect(end.wall.minute).toBe(30);
  });
});
