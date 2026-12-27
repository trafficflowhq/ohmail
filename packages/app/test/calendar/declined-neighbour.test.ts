import { expect, it, vi } from "vitest";
import { readerZones } from "@ohmail/app-logic/calendar";
import { overlapTags } from "../../src/calendar/overlap-tags.js";
import type { CalendarEventFace } from "../../src/calendar/faces.js";
import type { Text } from "../../src/text/index.js";

const say = vi.fn(
  (_key: string, values?: { title?: string }) => values?.title ?? "overlap",
) as unknown as Text;
const zones = readerZones();

function at(
  id: string,
  title: string,
  state: CalendarEventFace["state"],
  said?: CalendarEventFace["said"],
): CalendarEventFace {
  return {
    id,
    title,
    state,
    tone: null,
    start: { kind: "instant", epochMs: Date.UTC(2026, 11, 26, 9) },
    end: { kind: "instant", epochMs: Date.UTC(2026, 11, 26, 10) },
    ...(said && { said }),
  } as unknown as CalendarEventFace;
}

it("gives no tag for a meeting the account has already declined", () => {
  const work = at("w", "Work", "plain");
  const standup = at("s", "Standup", "plain", { answer: "declined", apart: false });
  expect(overlapTags(standup, [work, standup], "UTC", zones, say)).toEqual([]);
  expect(overlapTags(work, [work, standup], "UTC", zones, say)).toEqual([]);
});

it("still tags the meeting when the answer is only tentative", () => {
  const work = at("w", "Work", "plain");
  const standup = at("s", "Standup", "maybe", { answer: "tentative", apart: false });
  expect(overlapTags(work, [work, standup], "UTC", zones, say)).toEqual([{ text: "Standup", tone: null }]);
});
