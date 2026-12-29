/** @vitest-environment jsdom */
/**
 * THE PLUS PRESSED WHILE THE CALENDAR IS STILL LOADING IS KEPT: the new event opens once a calendar that can be
 * written arrives; when loading ends with none, the calendar settings open; leaving the calendar drops the kept press.
 */
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useNewEvent } from "../../src/calendar/use-new-event.js";

const world = vi.hoisted(() => ({
  loading: true,
  connections: [] as { entity: { id: string } }[],
  go: vi.fn(),
  flush: undefined as undefined | (() => void),
  address: "kept-place",
  place: "week",
  words: {} as { panel?: string },
  port: {
    subscribe: (cb: () => void) => {
      world.flush = cb;
      return () => {};
    },
  },
}));

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({
    host: {
      wires: { calendar: world.port },
      engine: {
        store: { entries: (kind: string) => (kind === "calendar_connection" ? world.connections : []) },
      },
      device: { address: { read: () => world.address } },
    },
    commands: { go: world.go, calendarDraftHome: () => ({ place: "week", words: {} }) },
    route: { place: world.place, sub: null, open: null, stage: null, words: world.words },
  }),
  useCalendarDraftSeed: () => ({ current: null }),
}));
vi.mock("../../src/frame/windows.js", () => ({
  useWindowHost: () => ({ current: null }),
  useOpenWindow: () => null,
}));
vi.mock("../../src/frame/route.js", () => ({ fragmentOf: () => world.address }));
vi.mock("../../src/host/index.js", () => ({ NONE: {} }));
vi.mock("../../src/text/index.js", () => ({
  useText: () => (key: string) => key,
  useTimeZone: () => "UTC",
}));
vi.mock("../../src/month/MonthRunScope.js", () => ({
  useMonthDraftRange: () => ({ run: null, saved: null, phoneDay: null }),
}));
vi.mock("../../src/calendar/use-agenda-panel.js", () => ({ draftAgendaWord: () => ({}) }));
vi.mock("../../src/calendar/CalendarFirstStep.js", () => ({
  useCalendarLoading: () => world.loading,
}));

const seen: { current: ReturnType<typeof useNewEvent> } = { current: null };

function Drawn() {
  seen.current = useNewEvent(undefined, true);
  return null;
}

function arrivals(): void {
  world.connections = [{ entity: { id: "first-account" } }];
  world.loading = false;
  act(() => world.flush?.());
}

function openedPanels(): unknown[] {
  return world.go.mock.calls
    .map(([target]) => (target as { words?: { panel?: string } }).words?.panel ?? null)
    .filter((panel) => panel !== null);
}

beforeEach(() => {
  world.loading = true;
  world.place = "week";
  world.words = {};
  world.connections = [];
  world.go.mockClear();
  world.flush = undefined;
});

afterEach(cleanup);

describe("the plus pressed while the calendars are still loading", () => {
  it("keeps the press until a calendar arrives, then opens the new event once and never the settings", () => {
    render(<Drawn />);
    expect(typeof seen.current).toBe("function");
    seen.current?.();
    expect(world.go).not.toHaveBeenCalled();
    arrivals();
    expect(world.go.mock.calls.length).toBe(1);
    expect(openedPanels()).toEqual(["new"]);
    expect(world.go.mock.calls[0]![0]).toMatchObject({ place: "week" });
  });

  it("opens the calendar settings when loading ends without a calendar", () => {
    const view = render(<Drawn />);
    seen.current?.();
    expect(world.go).not.toHaveBeenCalled();
    world.loading = false;
    view.rerender(<Drawn />);
    expect(world.go.mock.calls).toEqual([[{ place: "calsettings" }]]);
  });

  it("drops the kept press when the person goes to the mail before the answer", () => {
    render(<Drawn />);
    seen.current?.();
    cleanup();
    world.connections = [{ entity: { id: "first-account" } }];
    act(() => world.flush?.());
    expect(world.go).not.toHaveBeenCalled();
  });

  it.each([
    ["another place", () => (world.place = "frommail")],
    ["the invitations beside it", () => (world.words = { panel: "invitations" })],
  ])("drops the kept press when the person opens %s of the calendar, whose rail stays", (_, go) => {
    const view = render(<Drawn />);
    seen.current?.();
    go();
    view.rerender(<Drawn />);
    arrivals();
    expect(world.go).not.toHaveBeenCalled();
  });

  it("opens one new event when the press comes twice while it is kept", () => {
    render(<Drawn />);
    seen.current?.();
    seen.current?.();
    arrivals();
    expect(world.go.mock.calls.length).toBe(1);
    expect(openedPanels()).toEqual(["new"]);
  });

  it("opens as soon as a calendar is there, while others are still being read, and once", () => {
    render(<Drawn />);
    seen.current?.();
    world.connections = [{ entity: { id: "first-account" } }];
    act(() => world.flush?.());
    expect(openedPanels()).toEqual(["new"]);
    world.loading = false;
    act(() => world.flush?.());
    expect(world.go.mock.calls.length).toBe(1);
  });

  it("with a calendar there from the start, the press opens the new event at once", () => {
    world.connections = [{ entity: { id: "first-account" } }];
    render(<Drawn />);
    expect(typeof seen.current).toBe("function");
    seen.current?.();
    expect(world.go.mock.calls.length).toBe(1);
    expect(openedPanels()).toEqual(["new"]);
  });
});
