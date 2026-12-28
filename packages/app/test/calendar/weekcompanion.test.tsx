/** @vitest-environment jsdom */
/** A press in the rail's small month must keep the agenda panel word, the way the header already does. */
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps, ReactNode } from "react";
import { CalendarRail } from "../../src/calendar/CalendarRail.js";
import { CalendarMiniMonth } from "../../src/calendar/CalendarMiniMonth.js";

const { seen } = vi.hoisted(() => ({ seen: { props: [] as unknown[] } }));
vi.mock("@ohmail/ui/calendar", async (o) => ({
  ...(o as object),
  CalendarRail: (p: { readonly mini?: ReactNode }) => <>{p.mini}</>,
}));
vi.mock("../../src/calendar/CalendarMiniMonth.js", () => ({
  CalendarMiniMonth: (p: unknown) => (seen.props.push(p), null),
}));
vi.mock("../../src/frame/commands.js", async (o) => {
  const { NONE } = await import("../../src/host/index.js");
  return { ...(o as object), useFrame: () => ({ host: { wires: { calendar: NONE } } }) };
});
vi.mock("../../src/text/index.js", async (o) => ({
  ...(o as object),
  useText: () => (key: string) => key,
  useLocale: () => "en",
  useTimeZone: () => "UTC",
}));
vi.mock("../../src/calendar/where.js", async (importOriginal) => ({
  ...((await importOriginal()) as object),
  useNow: () => Date.UTC(2026, 11, 27),
}));
vi.mock("../../src/month/MonthRunScope.js", async (o) => ({
  ...(o as object),
  useMonthViewport: () => null,
}));
vi.mock("../../src/calendar/check.js", async (o) => ({ ...(o as object), useCalendarCheck: () => null }));
vi.mock("../../src/calendar/use-new-event.js", async (o) => ({ ...(o as object), useNewEvent: () => null }));
vi.mock("../../src/calendar/patterns.js", async (o) => ({ ...(o as object), useMailPatterns: () => false }));
vi.mock("../../src/calendar/CalendarFirstStep.js", async (o) => ({
  ...(o as object),
  useCalendarLoading: () => false,
}));
vi.mock("../../src/calendar/use-rail-calendars.js", async (o) => ({
  ...(o as object),
  useRailCalendars: () => ({ rows: [], shown: 0, all: 0, menu: null }),
}));

const go = vi.fn();

function draw(words: Record<string, unknown>) {
  const plan = {
    size: "expanded",
    short: false,
    pointer: "fine",
    device: "desktop",
    pose: null,
    rail: "words",
    columns: 2,
    handles: false,
  };
  const fixture = {
    plan,
    form: "words",
    route: { place: "week", sub: "2026-12-27", words },
    commands: { go },
    switcher: null,
    notice: null,
  } as unknown as ComponentProps<typeof CalendarRail>;
  render(<CalendarRail {...fixture} />);
}

const lastMini = () => seen.props[seen.props.length - 1] as ComponentProps<typeof CalendarMiniMonth>;

beforeEach(() => {
  seen.props = [];
  go.mockClear();
});
afterEach(cleanup);

describe("the rail's small month keeps the agenda panel", () => {
  it("sends the agenda word with each destination while the panel shows", () => {
    draw({ panel: "agenda", q: "old" });
    const mini = lastMini();
    mini.onPick?.("2026-12-29");
    mini.onWeek?.("2026-12-28");
    mini.onMonth?.("2027-01-01");
    expect(go.mock.calls).toEqual([
      [{ place: "week", sub: "2026-12-29", words: { panel: "agenda" } }],
      [{ place: "week", sub: "2026-12-28", words: { panel: "agenda" } }],
      [{ place: "month", sub: "2027-01-01", words: { panel: "agenda" } }],
    ]);
  });

  it("leaves the words out when no panel is open", () => {
    draw({});
    lastMini().onPick?.("2026-12-29");
    expect(go).toHaveBeenCalledWith({ place: "week", sub: "2026-12-29" });
    expect(Object.keys(go.mock.calls[0]![0]!)).toEqual(["place", "sub"]);
  });
});
