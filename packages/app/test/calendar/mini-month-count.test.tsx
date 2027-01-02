/** @vitest-environment jsdom */
/**
 * THE SMALL MONTH IS LAID OUT ONCE: five redraws with nothing moved keep the one layout, and every value
 * the layout stands on — the zone, the day, the pick, the events, the shown calendars — lays it out once
 * more when that one value moves.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { monthWeeks } from "@ohmail/app-logic/calendar";
import calendarEn from "../../messages/calendar.en.json" with { type: "json" };
import calsearchEn from "../../messages/calsearch.en.json" with { type: "json" };
import sharedEn from "../../messages/shared.en.json" with { type: "json" };
import { CalendarMiniMonth } from "../../src/calendar/CalendarMiniMonth.js";
import { TextProvider, type Messages } from "../../src/text/index.js";

interface FakeWall {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
}

type FakeTime =
  | { readonly kind: "date"; readonly year: number; readonly month: number; readonly day: number }
  | { readonly kind: "zoned"; readonly wall: FakeWall; readonly tzid: string };

interface Fake {
  readonly id: string;
  readonly start: FakeTime;
  readonly end: FakeTime;
}

const world = vi.hoisted(() => ({ faces: null as { readonly events: readonly Fake[] } | null }));

vi.mock("@ohmail/app-logic/calendar", async (importOriginal) => {
  const real = await importOriginal<typeof import("@ohmail/app-logic/calendar")>();
  return { ...real, monthWeeks: vi.fn(real.monthWeeks) };
});

vi.mock("../../src/calendar/where.js", async (load) => {
  const real = await load<typeof import("../../src/calendar/where.js")>();
  return {
    ...real,
    useSources: (() => null) as unknown as typeof real.useSources,
    useFaces: (() => world.faces) as unknown as typeof real.useFaces,
  };
});

vi.mock("../../src/frame/commands.js", async (load) => {
  const real = await load<typeof import("../../src/frame/commands.js")>();
  const frame = () => ({
    host: { wires: { calendar: "none" } },
    route: { place: "week" },
    plan: { device: "desktop" },
  });
  return { ...real, useFrame: frame as unknown as typeof real.useFrame };
});

const laid = vi.mocked(monthWeeks);
const WORDS = { ...calendarEn, ...calsearchEn, ...sharedEn } as unknown as Messages;
const ANCHOR = "2026-12-25";
const TODAY = "2026-12-25";
const PICK = () => undefined;

/** A whole day: date kind, the same day for start and end. */
function onDay(day: number): FakeTime {
  return { kind: "date", year: 2026, month: 12, day };
}

/** Late on the 25th in New York: the 25th there, the 26th once the reader reads in UTC. */
function lateNight(): FakeTime {
  return {
    kind: "zoned",
    wall: { year: 2026, month: 12, day: 25, hour: 23, minute: 0, second: 0 },
    tzid: "America/New_York",
  };
}

function event(id: string, start: FakeTime): Fake {
  return { id, start, end: start };
}

function crowd(numberOfEvents: number): readonly Fake[] {
  const events: Fake[] = [];
  for (let i = 0; i < numberOfEvents; i += 1) events.push(event(`cedar ${i}`, onDay(1 + (i % 27))));
  return events;
}

function tree(anchor = ANCHOR, today = TODAY, zone = "America/New_York") {
  return (
    <TextProvider locale="en" timeZone={zone} messages={WORDS}>
      <CalendarMiniMonth anchor={anchor} today={today} weekStart={0} mode="rail" onPick={PICK} />
    </TextProvider>
  );
}

function dayNamed(part: RegExp) {
  return screen.getByRole("button", { name: part });
}

function staysOnOneLayout(numberOfEvents: number) {
  world.faces = { events: crowd(numberOfEvents) };
  const view = render(tree());
  expect(laid).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("grid").getAttribute("aria-label")).toBe("December");
  laid.mockClear();
  view.rerender(tree());
  view.rerender(tree());
  view.rerender(tree());
  view.rerender(tree());
  view.rerender(tree());
  expect(laid).toHaveBeenCalledTimes(0);
  expect(screen.getByRole("grid").getAttribute("aria-label")).toBe("December");
  cleanup();
}

afterEach(cleanup);
/* The hook returns nothing: a returned function would stand as a cleanup vitest calls after the test. */
beforeEach(() => {
  laid.mockClear();
});

describe("the small month is laid out once", () => {
  it("stays on its one layout across five redraws with nothing moved, at any crowd size", () => {
    staysOnOneLayout(50);
    staysOnOneLayout(500);
  });

  it("lays out once more when any one value moves, and the right day carries it", () => {
    world.faces = { events: [event("cedar", lateNight())] };
    const view = render(tree());
    expect(laid).toHaveBeenCalledTimes(1);
    expect(dayNamed(/25 December/).getAttribute("data-busy")).toBe("");
    laid.mockClear();

    /* A changed zone: the late night moves from the 25th to the 26th. */
    view.rerender(tree(ANCHOR, TODAY, "UTC"));
    expect(laid).toHaveBeenCalledTimes(1);
    expect(dayNamed(/25 December/).hasAttribute("data-busy")).toBe(false);
    expect(dayNamed(/26 December/).getAttribute("data-busy")).toBe("");
    laid.mockClear();

    /* A new day at midnight: the ring stands on it. */
    view.rerender(tree(ANCHOR, "2026-12-24", "UTC"));
    expect(laid).toHaveBeenCalledTimes(1);
    expect(dayNamed(/24 December/).getAttribute("aria-current")).toBe("date");
    laid.mockClear();

    /* Another picked day: the pick stands on it. */
    view.rerender(tree("2026-12-18", "2026-12-24", "UTC"));
    expect(laid).toHaveBeenCalledTimes(1);
    expect(dayNamed(/18 December/).getAttribute("data-picked")).toBe("");
    laid.mockClear();

    /* An event added: its day carries the mark and its count. */
    world.faces = { events: [event("cedar", lateNight()), event("birch", onDay(10))] };
    view.rerender(tree("2026-12-18", "2026-12-24", "UTC"));
    expect(laid).toHaveBeenCalledTimes(1);
    expect(dayNamed(/10 December/).getAttribute("data-busy")).toBe("");
    expect(dayNamed(/10 December/).getAttribute("aria-description")).toBe("1 event");
    laid.mockClear();

    /* An event removed: the mark goes. */
    world.faces = { events: [event("cedar", lateNight())] };
    view.rerender(tree("2026-12-18", "2026-12-24", "UTC"));
    expect(laid).toHaveBeenCalledTimes(1);
    expect(dayNamed(/10 December/).hasAttribute("data-busy")).toBe(false);
    laid.mockClear();

    /* The calendar hidden: no marks left. */
    world.faces = null;
    view.rerender(tree("2026-12-18", "2026-12-24", "UTC"));
    expect(laid).toHaveBeenCalledTimes(1);
    expect(dayNamed(/26 December/).hasAttribute("data-busy")).toBe(false);
  });

  it("lays out once in the strip and once in the picker", () => {
    world.faces = { events: [event("cedar", onDay(2))] };
    render(
      <TextProvider locale="en" timeZone="UTC" messages={WORDS}>
        <CalendarMiniMonth anchor="2026-12-02" today={TODAY} weekStart={0} mode="strip" onPick={PICK} />
      </TextProvider>,
    );
    expect(laid).toHaveBeenCalledTimes(1);
    laid.mockClear();
    cleanup();
    render(
      <TextProvider locale="en" timeZone="UTC" messages={WORDS}>
        <CalendarMiniMonth anchor="2026-12-25" today={TODAY} weekStart={0} mode="picker" onPick={PICK} />
      </TextProvider>,
    );
    expect(laid).toHaveBeenCalledTimes(1);
  });
});
