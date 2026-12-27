/** @vitest-environment jsdom */
/**
 * CLOSING THE PANEL KEEPS AN UNANSWERED INVITATION: closePanel carries the invitation word along when it names the
 * open letter, so openFace still finds the pending face after Close; a stale word naming another letter is dropped.
 */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useCalendarCanvas } from "../../src/calendar/use-calendar-canvas.js";
import { openFace } from "../../src/calendar/open-face.js";
import type { CalendarEventFace } from "../../src/calendar/faces.js";
import type { Route } from "../../src/frame/contract.js";

vi.mock("../../src/frame/commands.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/frame/commands.js")>()),
  useFrame: () => ({ host: { device: { build: { surface: "desktop" } } } }),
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

const pending = { id: "i", waits: true } as unknown as CalendarEventFace;

function dayRoute(open: string): Route {
  return {
    place: "day",
    sub: "2026-12-25",
    open,
    stage: null,
    words: { panel: "invitations", invitation: "i" },
  };
}

function closed(route: Route): Route {
  const go = vi.fn();
  const props = {
    route,
    where: { place: "day", now: { minutes: 0 } },
    plan: { device: "desktop" },
    settings: {},
    agendaPanel: {},
    found: { events: [] },
    sources: { calendars: [] },
    port: {},
  } as unknown as Parameters<typeof useCalendarCanvas>[0];
  const commands = { go } as unknown as Parameters<typeof useCalendarCanvas>[1];
  const { result } = renderHook(() => useCalendarCanvas(props, commands, undefined, { current: null }));
  result.current.closePanel();
  return go.mock.calls[0][0];
}

describe("closing the panel keeps the pending invitation", () => {
  it("carries the invitation word when it names the open letter and still resolves the pending face", () => {
    const route = dayRoute("i");
    const target = closed(route);
    expect(target).toMatchObject({ place: "day", sub: "2026-12-25", open: "i" });
    expect(target.words).toEqual({ invitation: "i" });
    expect(openFace({ ...route, ...target }, [], [], pending)).toBe(pending);
  });

  it("drops a stale word naming another letter than the open one", () => {
    const target = closed(dayRoute("e"));
    expect(target).toMatchObject({ place: "day", sub: "2026-12-25", open: "e" });
    expect(target.words).toEqual({});
  });
});
