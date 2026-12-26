/**
 * Graph sometimes writes originalStart's numeric offset without the RFC 3339 colon (a +0545 rather
 * than +05:45). The compact form must name the same moment; a compact form that still names no zone
 * (+2460, -0360) stays a lost day.
 */
import { intlZones } from "@ohmail/cal-core";
import { describe, expect, it } from "vitest";
import { recordOf } from "../src/microsoft/convert.js";

const ZONES = intlZones();

const day = (originalStart: string) =>
  recordOf({ id: "one", seriesMasterId: "weekly", type: "exception", originalStart }, ZONES, 0);

describe("a moved meeting keeps its day when the offset drops its colon", () => {
  it("reads a compact +0545 offset", () => {
    expect(day("2026-11-19T08:00:00+0545")).toMatchObject({
      kind: "day",
      changed: true,
      originalStartMs: Date.UTC(2026, 10, 19, 2, 15),
    });
  });

  it("reads a compact -0330 offset", () => {
    expect(day("2026-11-19T08:00:00-0330")).toMatchObject({
      kind: "day",
      changed: true,
      originalStartMs: Date.UTC(2026, 10, 19, 11, 30),
    });
  });

  it("keeps the full-colon form at the same moment", () => {
    expect(day("2026-11-19T08:00:00+05:45")).toMatchObject({
      kind: "day",
      changed: true,
      originalStartMs: Date.UTC(2026, 10, 19, 2, 15),
    });
  });

  it("still loses a day whose compact offset names no zone", () => {
    expect(day("2026-11-19T08:00:00+2460")).toMatchObject({ kind: "lost_day" });
    expect(day("2026-11-19T08:00:00-0360")).toMatchObject({ kind: "lost_day" });
  });
});
