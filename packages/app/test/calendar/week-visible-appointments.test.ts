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

function letter(day: number, id: string): CalendarEventFace {
  return {
    id,
    title: "a letter",
    people: [],
    start: { kind: "date", year: 2026, month: 11, day },
    end: { kind: "date", year: 2026, month: 11, day: day + 1 },
    second: null,
    notes: null,
    ref: { event: id, occurrence: null, day: `2026-11-${day}` },
  } as unknown as CalendarEventFace;
}

/** Two single all-day events, the Friday of the week and the Saturday after it. */
const events = [letter(20, "20"), letter(21, "21")];

function input(weekdaysOnly: boolean) {
  return {
    where: {
      place: "week",
      nowMs: 0,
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
    route: { place: "week", sub: null, open: "20", stage: null, words: {} },
    keysHere: true,
    zone: "UTC",
    zones: readerZones(),
    events,
    panelOn: false,
    weekdaysOnly,
  } as unknown as Parameters<typeof useEventBrowse>[0];
}

/** One j press with the view bindings gathered from a fresh render. */
function pressJ(weekdaysOnly: boolean) {
  mock.bindings.length = 0;
  mock.go.mockClear();
  mock.event.mockClear();
  const { unmount } = renderHook(() => useEventBrowse(input(weekdaysOnly)));
  const binding = mock.bindings.find((b) => b.group === "view" && b.chord === "j");
  expect(binding).toBeDefined();
  binding?.run(new KeyboardEvent("keydown", { key: "j" }));
  unmount();
}

describe("walking events in a week that hides weekends", () => {
  it("with weekdays hidden j stays put instead of opening Saturday's event", () => {
    pressJ(true);
    expect(mock.go).not.toHaveBeenCalled();
    expect(mock.event).not.toHaveBeenCalled();
  });

  it("with weekends shown j goes to the next day's event", () => {
    pressJ(false);
    expect(mock.go).toHaveBeenCalledWith({ place: "week", sub: "2026-11-21", open: "21", words: {} });
  });
});
