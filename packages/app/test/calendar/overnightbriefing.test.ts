import { expect, it, vi } from "vitest";
import { readerZones } from "@ohmail/app-logic/calendar";
import { overlapTags } from "../../src/calendar/overlap-tags.js";
import type { CalendarEventFace } from "../../src/calendar/faces.js";
import type { Text } from "../../src/text/index.js";

const t = vi.fn((key: string, args?: { title?: string }) => args?.title ?? key) as unknown as Text;
const zones = readerZones();

function at(id: string, title: string, fromHour: number, toHour: number): CalendarEventFace {
  return {
    id,
    title,
    state: "plain",
    tone: null,
    start: { kind: "instant", epochMs: Date.UTC(2026, 11, 28, fromHour) },
    end: { kind: "instant", epochMs: Date.UTC(2026, 11, 28, toHour) },
  } as unknown as CalendarEventFace;
}

it("tags the agenda-only meeting that crosses midnight", () => {
  const shift = at("shift", "Shift", 23, 26);
  const briefing = at("briefing", "Briefing", 25, 26);
  const tags = overlapTags(shift, [shift], "UTC", zones, t, [shift, briefing]);
  expect(tags).toEqual([{ text: "Briefing", tone: null }]);
});

it("keeps one tag when the meeting is listed in both places", () => {
  const shift = at("shift", "Shift", 23, 26);
  const briefing = at("briefing", "Briefing", 25, 26);
  const tags = overlapTags(shift, [shift, briefing], "UTC", zones, t, [shift, briefing]);
  expect(tags).toEqual([{ text: "Briefing", tone: null }]);
});

it("stays quiet with only the day view and no agenda beside it", () => {
  const shift = at("shift", "Shift", 23, 26);
  expect(overlapTags(shift, [shift], "UTC", zones, t)).toEqual([]);
});
