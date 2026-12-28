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

/** The Sunday of the week, in Zurich then and now: an instant face each test places on it. */
const sunday = Date.UTC(2026, 9, 25);
const minuteMs = 60_000;

function meeting(id: string, hour: number): CalendarEventFace {
  return {
    id,
    title: "a meeting",
    people: [],
    start: { kind: "instant", epochMs: sunday + hour * hourUnits() },
    end: { kind: "instant", epochMs: sunday + (hour + 0.5) * hourUnits() },
    second: null,
    notes: null,
    ref: { event: id, occurrence: null, day: "2026-10-25" },
  } as unknown as CalendarEventFace;
}

const hourUnits = () => 60 * minuteMs;
/** Three short meetings on the same Sunday, an hour apart and a further two apart. */
const events = [meeting("early", 0), meeting("later", 1), meeting("next", 3)];

function input(nowMs: number, minutes: number) {
  return {
    where: {
      place: "week",
      nowMs,
      now: { day: "2026-10-25", minutes },
      today: "2026-10-25",
      anchorDay: "2026-10-25",
      anchor: "2026-10-25",
      span: { first: "2026-10-19", last: "2026-10-25" },
      agenda: { first: "2026-10-19", last: "2026-10-25", days: 7, keepAt: () => undefined },
    },
    route: { place: "week", sub: null, open: null, stage: null, words: {} },
    keysHere: true,
    zone: "Europe/Zurich",
    zones: readerZones(),
    events,
    panelOn: false,
    weekdaysOnly: false,
  } as unknown as Parameters<typeof useEventBrowse>[0];
}

/** One key press with the bindings gathered from a fresh render. */
function press(chord: string, nowMs: number, minutes: number) {
  mock.bindings.length = 0;
  mock.go.mockClear();
  mock.event.mockClear();
  const { unmount } = renderHook(() => useEventBrowse(input(nowMs, minutes)));
  const binding = mock.bindings.find((b) => b.group === "global" && b.chord === chord);
  expect(binding).toBeDefined();
  binding?.run(new KeyboardEvent("keydown", { key: chord }));
  unmount();
}

describe("the week's last day across the zone's shift", () => {
  it("Enter opens the meeting still in its half hour after it, not the one before", () => {
    press("Enter", Date.UTC(2026, 9, 25, 1, 5), 125);
    expect(mock.go).toHaveBeenCalledWith({ place: "week", sub: "2026-10-25", open: "later", words: {} });
  });

  it("before the shift, still the meeting whose moment has not come", () => {
    press("Enter", Date.UTC(2026, 9, 25, 0, 45), 165);
    expect(mock.go).toHaveBeenCalledWith({ place: "week", sub: "2026-10-25", open: "later", words: {} });
  });

  it("at the exact end of a meeting, the one after opens", () => {
    press("Enter", Date.UTC(2026, 9, 25, 1, 30), 150);
    expect(mock.go).toHaveBeenCalledWith({ place: "week", sub: "2026-10-25", open: "next", words: {} });
  });
});
