/** @vitest-environment jsdom */
/**
 * SEARCH REVEAL ON A WEEKEND MEETING THE HIDDEN WEEK NEVER SHOWS: open the meeting's own day instead of a week
 * whose weekend columns are hidden; keep the week for a weekday hit and for the compact one-day week.
 */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ViewEvent } from "@ohmail/app-logic/calendar";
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

function searchRoute(): Route {
  return { place: "calsearch", sub: "2026-12-24", open: null, stage: null, words: { q: "shift" } };
}

function revealFrom(width: number, pointer: "fine" | "coarse", day: string) {
  const go = vi.fn();
  const props = {
    route: searchRoute(),
    where: { place: "calsearch", anchor: "2026-12-28", now: { minutes: 0 } },
    plan: layoutPlan({ width, height: 800, pointer, posture: "flat", reducedMotion: false }),
    settings: { weekStart: 0, weekends: false },
    agendaPanel: { visible: false },
    found: { events: [] },
    sources: { calendars: [] },
    port: {},
  } as unknown as Parameters<typeof useCalendarCanvas>[0];
  const commands = { go } as unknown as Parameters<typeof useCalendarCanvas>[1];
  const { result } = renderHook(() => useCalendarCanvas(props, commands, undefined, { current: null }));
  const hit = { id: "shift@7", ref: { event: "shift", occurrence: null, day } } as unknown as ViewEvent;
  result.current.acts.reveal(hit);
  return go.mock.calls.map(([to]) => to);
}

describe("search reveal on a meeting the hidden week never shows", () => {
  it("opens the day view for a hidden Saturday", () => {
    expect(revealFrom(1280, "fine", "2026-12-26")).toEqual([
      { words: {}, place: "day", sub: "2026-12-26", open: "shift@7" },
    ]);
  });

  it("opens the day view for a hidden Sunday", () => {
    expect(revealFrom(1280, "fine", "2026-12-27")).toEqual([
      { words: {}, place: "day", sub: "2026-12-27", open: "shift@7" },
    ]);
  });

  it("keeps the week for a weekday the week shows", () => {
    expect(revealFrom(1280, "fine", "2026-12-28")).toEqual([
      { words: {}, place: "week", sub: "2026-12-28", open: "shift@7" },
    ]);
  });

  it("keeps the week on the compact phone week", () => {
    expect(revealFrom(390, "coarse", "2026-12-26")).toEqual([
      { words: {}, place: "week", sub: "2026-12-26", open: "shift@7" },
    ]);
  });
});
