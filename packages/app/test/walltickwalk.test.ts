/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readerZones } from "@ohmail/app-logic/calendar";
import type { CalendarEventFace } from "../src/calendar/faces.js";
import { useEventBrowse } from "../src/calendar/use-event-browse.js";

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
vi.mock("../src/calendar/patterns.js", () => ({ useMailPatterns: () => true }));
vi.mock("../src/frame/commands.js", () => ({
  useFrame: () => ({ commands: { go: mock.go, event: mock.event } }),
}));
vi.mock("../src/text/index.js", () => ({ useText: () => (key: string) => key }));

afterEach(cleanup);

const day = { year: 2026, month: 11, day: 20 };
const wall = (hour: number, minute: number, second: number) => ({ ...day, hour, minute, second });

function floatingMeeting(
  id: string,
  from: Parameters<typeof wall>,
  to: Parameters<typeof wall>,
): CalendarEventFace {
  return {
    id,
    start: { kind: "floating", wall: wall(...from) },
    end: { kind: "floating", wall: wall(...to) },
    ref: { event: id, occurrence: null, day: "2026-11-20" },
  } as unknown as CalendarEventFace;
}

/** One meeting live until 10:00:45 on the twentieth and one after it, both floating. */
const events = [
  floatingMeeting("live", [9, 15, 0], [10, 0, 45]),
  floatingMeeting("next", [11, 0, 0], [12, 0, 0]),
];

function input(nowMs: number) {
  return {
    where: {
      place: "week",
      nowMs,
      now: { day: "2026-11-20", minutes: 600 },
      today: "2026-11-20",
      anchorDay: "2026-11-20",
      anchor: "2026-11-20",
      span: { first: "2026-11-16", last: "2026-11-22" },
      agenda: { first: "2026-11-16", last: "2026-11-22", days: 7, keepAt: () => undefined },
    },
    route: { place: "week", sub: null, open: null, stage: null, words: {} },
    keysHere: true,
    zone: "UTC",
    zones: readerZones(),
    events,
    panelOn: false,
    weekdaysOnly: false,
  } as unknown as Parameters<typeof useEventBrowse>[0];
}

/** One key press with the bindings gathered from a fresh render; Enter in global, j in view. */
function press(chord: string, nowMs: number) {
  mock.bindings.length = 0;
  mock.go.mockClear();
  mock.event.mockClear();
  const { unmount } = renderHook(() => useEventBrowse(input(nowMs)));
  const group = chord === "Enter" ? "global" : "view";
  const binding = mock.bindings.find((b) => b.group === group && b.chord === chord);
  expect(binding).toBeDefined();
  binding?.run(new KeyboardEvent("keydown", { key: chord }));
  unmount();
}

describe("a floating meeting with seconds left after the clock wakes", () => {
  it("Enter opens the meeting still inside its last minute", () => {
    press("Enter", Date.UTC(2026, 10, 20, 10, 0, 15));
    expect(mock.go).toHaveBeenCalledWith({ place: "week", sub: "2026-11-20", open: "live", words: {} });
  });

  it("j walks to the same meeting still inside its last minute", () => {
    press("j", Date.UTC(2026, 10, 20, 10, 0, 15));
    expect(mock.go).toHaveBeenCalledWith({ place: "week", sub: "2026-11-20", open: "live", words: {} });
  });

  it("at the exact end of the meeting, the one after opens", () => {
    press("Enter", Date.UTC(2026, 10, 20, 10, 0, 45));
    expect(mock.go).toHaveBeenCalledWith({ place: "week", sub: "2026-11-20", open: "next", words: {} });
  });
});
