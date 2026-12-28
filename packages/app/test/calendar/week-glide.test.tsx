/** @vitest-environment jsdom */
/**
 * ONE SWIPE ON A WIDE PHONE MOVES THE NEXT VISIBLE WEEK: the phone's stepDay keeps the compact week's single-day
 * step, but a week showing all seven dates must glide a whole week, not a single day.
 */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useCalendarCanvas } from "../../src/calendar/use-calendar-canvas.js";
import { layoutPlan } from "../../src/frame/layout-plan.js";
import type { Route } from "../../src/frame/contract.js";

vi.mock("../../src/frame/commands.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/frame/commands.js")>()),
  useFrame: () => ({ host: { device: { build: { surface: "phone" } } } }),
}));
vi.mock("../../src/text/index.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/text/index.js")>()),
  useLocale: () => "en",
}));
vi.mock("../../src/calendar/use-event-actions.js", () => ({
  useEventActions: () => ({ proposal: { preview: () => null, draft: false } }),
}));
vi.mock("../../src/calendar/use-event-clipboard.js", () => ({ useEventClipboard: () => ({}) }));
vi.mock("../../src/calendar/use-slot-draft.js", () => ({
  useSlotDraft: () => ({}),
  slotOnDay: () => null,
}));
vi.mock("../../src/calendar/use-event-drag.js", () => ({ useEventDrag: () => ({}) }));
vi.mock("../../src/calendar/use-event-letters.js", () => ({ useEventLetters: () => ({ letters: [] }) }));
vi.mock("../../src/calendar/later-letters.js", () => ({ useDrawnEvents: () => [] }));
vi.mock("../../src/calendar/canvas-gestures.js", () => ({
  canvasClickHandler: () => undefined,
  calendarDragHandler: () => undefined,
  calendarResizeHandler: () => undefined,
}));

afterEach(cleanup);

function weekRoute(): Route {
  return {
    place: "week",
    sub: "2026-12-30",
    open: null,
    stage: null,
    words: {},
  };
}

function stepFrom(width: number, direction: -1 | 1) {
  const go = vi.fn();
  const props = {
    route: weekRoute(),
    where: { place: "week", anchor: "2026-12-30", now: { minutes: 0 } },
    plan: layoutPlan({ width, height: 800, pointer: "coarse", posture: "flat", reducedMotion: false }),
    settings: {},
    agendaPanel: { visible: false },
    found: { events: [] },
    sources: { calendars: [] },
    port: {},
  } as unknown as Parameters<typeof useCalendarCanvas>[0];
  const commands = { go } as unknown as Parameters<typeof useCalendarCanvas>[1];
  const { result } = renderHook(() => useCalendarCanvas(props, commands, undefined, { current: null }));
  result.current.timeProps.stepDay?.(direction);
  return go.mock.calls.map(([to]) => to);
}

describe("one swipe on a wide phone moves the next visible week", () => {
  it("glides a whole week forward from the last day of the year", () => {
    const calls = stepFrom(640, 1);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({ place: "week", sub: "2027-01-06", words: {} });
  });

  it("glides a whole week back", () => {
    const calls = stepFrom(640, -1);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ place: "week", sub: "2026-12-23" });
  });

  it("keeps the single-day step on the compact week", () => {
    const calls = stepFrom(390, 1);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ place: "week", sub: "2026-12-31" });
  });
});
