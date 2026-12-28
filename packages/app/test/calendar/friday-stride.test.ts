/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readerZones } from "@ohmail/app-logic/calendar";
import type { CalendarEventFace } from "../../src/calendar/faces.js";
import { useEventBrowse } from "../../src/calendar/use-event-browse.js";

const mock = vi.hoisted(() => ({
  bindings: [] as { chord: string; group: string; run: (event: KeyboardEvent) => void }[],
  go: vi.fn(),
  event: vi.fn(),
}));

vi.mock("@ohmail/app-logic/keys", () => ({
  useKeyBindings: (bindings: typeof mock.bindings, group: string) => {
    for (const b of bindings) mock.bindings.push({ ...b, group });
  },
}));
vi.mock("../../src/calendar/patterns.js", () => ({ useMailPatterns: () => true }));
vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ commands: { go: mock.go, event: mock.event } }),
}));
vi.mock("../../src/text/index.js", () => ({ useText: () => (key: string) => key }));

afterEach(cleanup);

function letter(id: string, startDay: number, endDay: number): CalendarEventFace {
  return {
    id,
    title: "a letter",
    people: [],
    start: { kind: "date", year: 2026, month: 11, day: startDay },
    end: { kind: "date", year: 2026, month: 11, day: endDay },
    second: null,
    notes: null,
    ref: { event: id, occurrence: null, day: `2026-11-${startDay}` },
  } as unknown as CalendarEventFace;
}

/** The trip across Thursday and Friday, a single day on Thursday, and one on Saturday. */
const events = [letter("trip", 19, 21), letter("training", 19, 20), letter("visit", 21, 22)];

const input = (open: string | null) =>
  ({
    where: {
      place: "week",
      nowMs: Date.parse("2026-11-20T10:00Z"),
      now: { day: "2026-11-20", minutes: 600 },
      today: "2026-11-20",
      anchorDay: "2026-11-20",
      anchor: "2026-11-20",
      span: { first: "2026-11-16", last: "2026-11-22" },
      agenda: {
        first: "2026-11-16",
        last: "2026-11-22",
        days: 7,
        more: () => undefined,
        keepAt: () => undefined,
      },
    },
    route: { place: "week", sub: null, open, stage: null, words: {} },
    keysHere: true,
    zone: "UTC",
    zones: readerZones(),
    events,
    panelOn: false,
    weekdaysOnly: false,
  }) as unknown as Parameters<typeof useEventBrowse>[0];

/** One key press with the bindings gathered from a fresh render. */
function press(group: string, chord: string, open: string | null) {
  mock.bindings.length = 0;
  mock.go.mockClear();
  mock.event.mockClear();
  const { unmount } = renderHook(() => useEventBrowse(input(open)));
  const binding = mock.bindings.find((b) => b.group === group && b.chord === chord);
  expect(binding).toBeDefined();
  binding?.run(new KeyboardEvent("keydown", { key: chord }));
  unmount();
}

describe("a trip still running on the week's second day, with a day before and after it", () => {
  it("with the trip open j goes to the single day after it", () => {
    press("view", "j", "trip");
    expect(mock.go).toHaveBeenCalledTimes(1);
    expect(mock.go).toHaveBeenCalledWith({ place: "week", sub: "2026-11-21", open: "visit", words: {} });
  });

  it("with the trip open k goes to the single day before it", () => {
    press("view", "k", "trip");
    expect(mock.go).toHaveBeenCalledTimes(1);
    expect(mock.go).toHaveBeenCalledWith({ place: "week", sub: "2026-11-19", open: "training", words: {} });
  });

  it("Enter from nothing open still opens the trip on its running day", () => {
    press("global", "Enter", null);
    expect(mock.go).toHaveBeenCalledWith({ place: "week", sub: "2026-11-20", open: "trip", words: {} });
  });
});
