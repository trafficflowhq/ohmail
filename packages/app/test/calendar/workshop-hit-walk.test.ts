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

const DAY = ["2026-11-16", "2026-11-17", "2026-11-18"];
const ID = ["a", "b", "c"];
const TITLES = ["Workshop", "Lunch", "Workshop"];

/** Three consecutive one-day all-day events on the 16th through the 18th of November 2026. */
const events = TITLES.map((title, i) => ({
  id: ID[i],
  title,
  people: [],
  start: { kind: "date", year: 2026, month: 11, day: 16 + i },
  end: { kind: "date", year: 2026, month: 11, day: 17 + i },
  second: null,
  notes: null,
  ref: { event: ID[i], occurrence: null, day: DAY[i] },
})) as unknown as CalendarEventFace[];

function input(open: string | null) {
  return {
    where: {
      place: "calsearch",
      nowMs: 0,
      now: { day: DAY[0], minutes: 0 },
      today: DAY[0],
      anchorDay: DAY[0],
      anchor: DAY[0],
      span: { first: DAY[0], last: DAY[2] },
      agenda: { first: DAY[0], last: DAY[2], days: 3, more: () => undefined, keepAt: () => undefined },
    },
    route: { place: "calsearch", sub: null, open, stage: null, words: { q: "Workshop" } },
    keysHere: true,
    zone: "UTC",
    zones: readerZones(),
    events,
    panelOn: false,
  } as unknown as Parameters<typeof useEventBrowse>[0];
}

/** One key press with an event open, with the view bindings gathered from a fresh render. */
function press(chord: string, open: string | null) {
  mock.bindings.length = 0;
  mock.go.mockClear();
  mock.event.mockClear();
  const { unmount } = renderHook(() => useEventBrowse(input(open)));
  const binding = mock.bindings.find((b) => b.group === "view" && b.chord === chord);
  expect(binding).toBeDefined();
  binding?.run(new KeyboardEvent("keydown", { key: chord }));
  unmount();
}

describe("with an event open inside the search results", () => {
  it("j and k step through the hits the words found, in the search's own order", () => {
    press("j", "a");
    expect(mock.event).toHaveBeenCalledWith(events[2].ref);
    expect(mock.go).not.toHaveBeenCalled();
    press("k", "c");
    expect(mock.event).toHaveBeenCalledWith(events[0].ref);
    expect(mock.go).not.toHaveBeenCalled();
  });

  it("at the last hit j keeps still", () => {
    press("j", "c");
    expect(mock.event).not.toHaveBeenCalled();
    expect(mock.go).not.toHaveBeenCalled();
  });
});
