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

const moment = (kind: "instant" | "zoned", hour: number, minute: number, second: number) =>
  kind === "instant"
    ? { kind, epochMs: Date.UTC(2026, 11, 25, hour, minute, second) }
    : { kind, wall: { year: 2026, month: 12, day: 25, hour, minute, second }, tzid: "UTC" };

const face = (start: ReturnType<typeof moment>, end: ReturnType<typeof moment>): CalendarEventFace =>
  ({
    id: "morning stand-up",
    title: "morning stand-up",
    ref: { event: "morning stand-up", occurrence: null, day: ANCHOR },
    start,
    end,
  }) as unknown as CalendarEventFace;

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
  const open = vi.fn();
  const create = vi.fn();
  const view = renderHook(() =>
    useGridKeys({
      where,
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

describe("a held moment ending seconds past the hour", () => {
  it.each(["instant", "zoned"] as const)("%s: Enter opens the meeting, never creates", (kind) => {
    const { result, open, create } = mount([face(moment(kind, 8, 30, 0), moment(kind, 9, 0, 30))]);
    press("ArrowDown");
    expect(result.current).toBe(540);
    press("Enter");
    expect(open).toHaveBeenCalledTimes(1);
    expect(open.mock.calls[0]?.[0]).toEqual({ event: "morning stand-up", occurrence: null, day: ANCHOR });
    expect(create).not.toHaveBeenCalled();
  });

  it("ending exactly on the hour: Enter creates the hour", () => {
    const { result, open, create } = mount([face(moment("instant", 8, 30, 0), moment("instant", 9, 0, 0))]);
    press("ArrowDown");
    expect(result.current).toBe(540);
    press("Enter");
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith(ANCHOR, 540, 600);
    expect(open).not.toHaveBeenCalled();
  });
});
