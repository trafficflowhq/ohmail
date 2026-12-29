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

const ANCHOR = "2026-10-25";
const route: Route = { place: "day", sub: null, open: null, stage: null, words: {} };

/* A meeting from 00:30Z to 01:15Z on the day the Zurich clocks go back: 02:30 to 03:15 on the grid. */
function foldedFace(): CalendarEventFace {
  return {
    id: "folded-meeting",
    title: "folded meeting",
    ref: { event: "folded-meeting", occurrence: null, day: ANCHOR },
    start: { kind: "instant", epochMs: Date.UTC(2026, 9, 25, 0, 30) },
    end: { kind: "instant", epochMs: Date.UTC(2026, 9, 25, 1, 15) },
  } as unknown as CalendarEventFace;
}

function whereOf(): Where {
  return {
    place: "day",
    now: { day: { kind: "date", year: 2026, month: 10, day: 25 }, minutes: 180 },
    today: ANCHOR,
    anchor: ANCHOR,
    anchorDay: { kind: "date", year: 2026, month: 10, day: 25 },
  } as unknown as Where;
}

function mount() {
  const open = vi.fn();
  const create = vi.fn();
  const view = renderHook(() =>
    useGridKeys({
      where: whereOf(),
      events: [foldedFace()],
      route,
      keysHere: true,
      zone: "Europe/Zurich",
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

describe("a meeting that folds across the clock change", () => {
  it("the hour the cursor lands on inside the fold opens the meeting, not a new event", () => {
    const { result, open, create } = mount();
    press("ArrowDown");
    expect(result.current).toBe(180);
    press("Enter");
    expect(open).toHaveBeenCalledTimes(1);
    expect(open.mock.calls[0]?.[0]).toEqual({ event: "folded-meeting", occurrence: null, day: ANCHOR });
    expect(create).not.toHaveBeenCalled();
    expect(result.current).toBe(null);
  });

  it("an hour past the fold is still empty, so Enter creates there", () => {
    const { result, open, create } = mount();
    press("ArrowDown");
    press("Enter");
    expect(open).toHaveBeenCalledTimes(1);
    press("ArrowDown");
    press("ArrowDown");
    expect(result.current).toBe(240);
    press("Enter");
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith(ANCHOR, 240, 300);
    expect(open).toHaveBeenCalledTimes(1);
  });
});
