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

describe("the first meeting in the picked hour", () => {
  it.each(["day", "week"] as const)(
    "in %s: two meetings sharing the hour open the longer one, not the first listed",
    (place) => {
      const brief = faceOf("brief", Date.UTC(2026, 11, 25, 9), Date.UTC(2026, 11, 25, 9, 15));
      const review = faceOf("review", Date.UTC(2026, 11, 25, 9), Date.UTC(2026, 11, 25, 10));
      const { result, open, create } = mount(place, [brief, review]);
      press("ArrowDown");
      expect(result.current).toBe(540);
      press("Enter");
      expect(open).toHaveBeenCalledTimes(1);
      expect(open.mock.calls[0]?.[0]).toEqual({ event: "review", occurrence: null, day: ANCHOR });
      expect(create).not.toHaveBeenCalled();
    },
  );

  it("a meeting that ends at the hour's start leaves it empty, so Enter creates", () => {
    const morning = faceOf("morning", Date.UTC(2026, 11, 25, 8, 30), Date.UTC(2026, 11, 25, 9));
    const { create, open } = mount("day", [morning]);
    press("ArrowDown");
    press("Enter");
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith(ANCHOR, 540, 600);
    expect(open).not.toHaveBeenCalled();
  });
});
