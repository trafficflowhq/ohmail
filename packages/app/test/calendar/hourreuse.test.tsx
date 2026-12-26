/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readerZones } from "@ohmail/app-logic/calendar";
import type { KeyBinding } from "@ohmail/app-logic/keys";
import { useGridKeys } from "../../src/calendar/use-grid-keys.js";
import type { CalendarEventFace } from "../../src/calendar/faces.js";
import type { Where } from "../../src/calendar/where.js";
import type { Route } from "../../src/frame/contract.js";

const keys = vi.hoisted((): { latest: readonly KeyBinding[] } => ({ latest: [] }));
vi.mock("@ohmail/app-logic/keys", () => ({
  useKeyBindings: (bindings: readonly KeyBinding[]) => (keys.latest = bindings),
}));
vi.mock("../../src/text/index.js", () => ({ useText: () => (word: string) => word }));

const ANCHOR = "2026-12-25";
const DAY = { kind: "date", year: 2026, month: 12, day: 25 };
const route: Route = { place: "day", sub: null, open: null, stage: null, words: {} };

let startReads = 0;

// A floating meeting whose start counts every read, so a second hit() is visible.
function face(name: string, hour: number, endHour: number): CalendarEventFace {
  const start = { kind: "floating", wall: { year: 2026, month: 12, day: 25, hour, minute: 0, second: 0 } };
  return {
    id: name,
    title: name,
    ref: { event: name, occurrence: null, day: ANCHOR },
    get start() {
      startReads += 1;
      return start;
    },
    end: { kind: "floating", wall: { year: 2026, month: 12, day: 25, hour: endHour, minute: 0, second: 0 } },
  } as unknown as CalendarEventFace;
}

const where: Where = {
  place: "day",
  nowMs: 0,
  now: { day: DAY, minutes: 540 },
  today: ANCHOR,
  anchorDay: DAY,
  anchor: ANCHOR,
  span: { first: ANCHOR, last: ANCHOR },
  agenda: { first: ANCHOR, last: ANCHOR, days: 1, more: () => undefined, keepAt: () => undefined },
};

function mount(faces: readonly CalendarEventFace[]) {
  const open = vi.fn(),
    create = vi.fn();
  const base = { where, route, keysHere: true, zone: "UTC", zones: readerZones(), open, create };
  const view = renderHook(
    ({ faces }: { faces: readonly CalendarEventFace[] }) => useGridKeys({ ...base, events: faces }),
    { initialProps: { faces } },
  );
  return { view, open, create };
}

function press(chord: string) {
  const binding = keys.latest.find((b) => b.chord === chord);
  expect(binding).toBeDefined();
  act(() => binding?.run());
}

afterEach(() => {
  cleanup();
  startReads = 0;
});

describe("Enter on the picked hour reuses the event the render already found", () => {
  it("opens the later render's event without reading the faces again", () => {
    const { view, open, create } = mount([face("early stand-up", 7, 8)]);
    press("ArrowDown");
    expect(view.result.current).toBe(540);
    view.rerender({ faces: [face("late stand-up", 9, 10)] });
    expect(startReads).toBeGreaterThan(0);
    const before = startReads;
    press("Enter");
    expect(startReads).toBe(before);
    expect(open).toHaveBeenCalledTimes(1);
    expect(open.mock.calls[0]?.[0]).toEqual({ event: "late stand-up", occurrence: null, day: ANCHOR });
    expect(create).not.toHaveBeenCalled();
    expect(view.result.current).toBe(null);
  });

  it("a face gone before Enter: creates the hour with no start reads on Enter", () => {
    const { view, open, create } = mount([face("late stand-up", 9, 10)]);
    press("ArrowDown");
    view.rerender({ faces: [face("early stand-up", 7, 8)] });
    const before = startReads;
    press("Enter");
    expect(startReads).toBe(before);
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith(ANCHOR, 540, 600);
    expect(open).not.toHaveBeenCalled();
    expect(view.result.current).toBe(null);
  });
});
