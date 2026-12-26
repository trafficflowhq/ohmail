import { expect, it, vi } from "vitest";
import { readerZones } from "@ohmail/app-logic/calendar";
import { overlapTags } from "../../src/calendar/overlap-tags.js";
import type { CalendarEventFace } from "../../src/calendar/faces.js";
import type { Text } from "../../src/text/index.js";

const say = vi.fn(() => "overlap") as unknown as Text;
const zones = readerZones();

function at(id: string, title: string, letter?: unknown): CalendarEventFace {
  return {
    id,
    title,
    state: "plain",
    tone: null,
    start: { kind: "instant", epochMs: Date.UTC(2026, 11, 26, 9) },
    end: { kind: "instant", epochMs: Date.UTC(2026, 11, 26, 10) },
    ...(letter && { letter }),
  } as unknown as CalendarEventFace;
}

it("gives no tag while the organizer's letter cancels the meeting", () => {
  const work = at("w", "Work");
  const lunch = at("l", "Lunch", { id: "x", cancelled: true, text: "Cancelled" });
  expect(overlapTags(work, [work, lunch], "UTC", zones, say)).toEqual([]);
  expect(overlapTags(lunch, [work, lunch], "UTC", zones, say)).toEqual([]);
});

it("still tags the meeting once the letter says nothing of a cancellation", () => {
  const work = at("w", "Work");
  const lunch = at("l", "Lunch", { id: "x", cancelled: false, text: "Cancelled" });
  const tags = overlapTags(work, [work, lunch], "UTC", zones, say);
  expect(tags).toEqual([{ text: "overlap", tone: null }]);
  expect(say).toHaveBeenCalledWith("edit.overlaps", { title: "Lunch" });
});
