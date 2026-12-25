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
  useKeyBindings: (bindings: readonly KeyBinding[]) => {
    keys.latest = bindings;
  },
}));
vi.mock("../../src/text/index.js", () => ({ useText: () => (word: string) => word }));

const ANCHOR = "2026-12-25";
const DAY = { kind: "date", year: 2026, month: 12, day: 25 };
const route: Route = { place: "day", sub: null, open: null, stage: null, words: {} };

function faceOf(name: string, epochMs: number, endMs = epochMs): CalendarEventFace {
  return {
    id: name,
    title: name,
    ref: { event: name, occurrence: null, day: ANCHOR },
    start: { kind: "instant", epochMs },
    end: { kind: "instant", epochMs: endMs },
  } as unknown as CalendarEventFace;
}

function whereOf(place: "day" | "week"): Where {
  return {
    place,
    nowMs: 0,
    now: { day: DAY, minutes: 540 },
    today: ANCHOR,
    anchorDay: DAY,
    anchor: ANCHOR,
    span: { first: ANCHOR, last: ANCHOR },
    agenda: { first: ANCHOR, last: ANCHOR, days: 1, more: () => undefined, keepAt: () => undefined },
  };
}

function mount(place: "day" | "week", faces: readonly CalendarEventFace[]) {
  const open = vi.fn();
  const create = vi.fn();
  const view = renderHook(() =>
    useGridKeys({
      where: whereOf(place),
      events: faces,
      route,
      keysHere: true,
      zone: "UTC",
      zones: readerZones(),
      open,
      create,
    }),
  );
  return { result: view.result, open, create };
}

function press(chord: string) {
  const binding = keys.latest.find((b) => b.chord === chord);
  expect(binding).toBeDefined();
  act(() => {
    binding?.run();
  });
}

afterEach(cleanup);

describe("the hour picked under the cursor", () => {
  it.each(["day", "week"] as const)(
    "in %s: Enter opens the point that stands at the hour's start",
    (place) => {
      const { result, open, create } = mount(place, [faceOf("mark", Date.UTC(2026, 11, 25, 9))]);
      press("ArrowDown");
      expect(result.current).toBe(540);
      press("Enter");
      expect(open).toHaveBeenCalledTimes(1);
      expect(open.mock.calls[0]?.[0]).toEqual({ event: "mark", occurrence: null, day: ANCHOR });
      expect(create).not.toHaveBeenCalled();
      expect(result.current).toBe(null);
    },
  );

  it("a point and an event that both miss the hour: Enter creates it, and a point inside the hour still opens", () => {
    const ten = faceOf("ten", Date.UTC(2026, 11, 25, 10));
    const morning = faceOf("morning", Date.UTC(2026, 11, 25, 8), Date.UTC(2026, 11, 25, 9));
    const first = mount("day", [ten, morning]);
    press("ArrowDown");
    press("Enter");
    expect(first.create).toHaveBeenCalledTimes(1);
    expect(first.create).toHaveBeenCalledWith(ANCHOR, 540, 600);
    expect(first.open).not.toHaveBeenCalled();

    const half = faceOf("half", Date.UTC(2026, 11, 25, 9, 30));
    const second = mount("day", [half]);
    press("ArrowDown");
    press("Enter");
    expect(second.open).toHaveBeenCalledTimes(1);
    expect(second.create).not.toHaveBeenCalled();
  });
});
