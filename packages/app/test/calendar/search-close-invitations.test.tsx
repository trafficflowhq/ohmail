/** @vitest-environment jsdom */
/**
 * CLOSING INVITATIONS ON A DATED SEARCH KEEPS THE QUERY: closePanel on place calsearch carries the search word q
 * along, so the results survive the panel; on day places the invitation word behaviour is unchanged.
 */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useCalendarCanvas } from "../../src/calendar/use-calendar-canvas.js";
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

function searchRoute(): Route {
  return {
    place: "calsearch",
    sub: "2026-12-27",
    open: null,
    stage: null,
    words: { panel: "invitations", q: "choir" },
  };
}

function dayRoute(): Route {
  return {
    place: "day",
    sub: "2026-12-25",
    open: "i",
    stage: null,
    words: { panel: "invitations", invitation: "i" },
  };
}

function closed(route: Route): Route {
  const go = vi.fn();
  const props = {
    route,
    where: { place: route.place, now: { minutes: 0 } },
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

describe("closing invitations on a dated search keeps the query", () => {
  it("carries the search word and the place, sub and open of the search route", () => {
    const target = closed(searchRoute());
    expect(target).toEqual({
      place: "calsearch",
      sub: "2026-12-27",
      open: null,
      words: { q: "choir" },
    });
  });

  it("keeps the invitation word on a day route unchanged", () => {
    const target = closed(dayRoute());
    expect(target).toMatchObject({ place: "day", sub: "2026-12-25", open: "i" });
    expect(target.words).toEqual({ invitation: "i" });
  });
});
