/** @vitest-environment jsdom */
/** In the phone drawer over a scrolled month grid, Week, Year and Search each carry the shown month, not the route's day. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps, ReactNode } from "react";
import { CalendarRail } from "../../src/calendar/CalendarRail.js";

const { jump, go, mix } = vi.hoisted(() => ({
  jump: vi.fn(),
  go: vi.fn(),
  mix: async (original: () => Promise<object>, extra: Record<string, unknown>) => ({
    ...(await original()),
    ...extra,
  }),
}));

vi.mock("@ohmail/ui/calendar", (o) =>
  mix(o, { CalendarRail: (p: { readonly places?: ReactNode }) => <div>{p.places}</div> }),
);
vi.mock("@ohmail/ui/mail", (o) =>
  mix(o, {
    RailEntry: (p: { readonly onPress?: () => void; readonly children?: ReactNode }) => (
      <button type="button" onClick={p.onPress}>
        {p.children}
      </button>
    ),
  }),
);
vi.mock("../../src/frame/commands.js", async (o) => {
  const { NONE } = await import("../../src/host/index.js");
  return mix(o, { useFrame: () => ({ host: { wires: { calendar: NONE } } }) });
});
vi.mock("../../src/text/index.js", (o) =>
  mix(o, { useText: () => (key: string) => key, useLocale: () => "en", useTimeZone: () => "UTC" }),
);
vi.mock("../../src/calendar/where.js", (o) => mix(o, { useNow: () => Date.UTC(2026, 11, 28, 12) }));
vi.mock("../../src/month/MonthRunScope.js", (o) =>
  mix(o, { useMonthViewport: () => ({ month: "2027-02", jump }) }),
);
vi.mock("../../src/calendar/check.js", (o) => mix(o, { useCalendarCheck: () => null }));
vi.mock("../../src/calendar/use-new-event.js", (o) => mix(o, { useNewEvent: () => null }));
vi.mock("../../src/calendar/patterns.js", (o) => mix(o, { useMailPatterns: () => false }));
vi.mock("../../src/calendar/CalendarFirstStep.js", (o) => mix(o, { useCalendarLoading: () => false }));
vi.mock("../../src/calendar/use-rail-calendars.js", (o) =>
  mix(o, { useRailCalendars: () => ({ rows: [], shown: 0, all: 0, menu: null }) }),
);
vi.mock("../../src/calendar/CalendarMiniMonth.js", (o) => mix(o, { CalendarMiniMonth: () => null }));

function draw(sub: string) {
  const fixture = {
    plan: {
      size: "medium",
      short: false,
      pointer: "coarse",
      device: "phone",
      pose: null,
      rail: "dock",
      columns: 1,
      handles: false,
    },
    form: "words",
    route: { place: "month", sub, words: {} },
    commands: { go },
    switcher: null,
  } as unknown as ComponentProps<typeof CalendarRail>;
  render(<CalendarRail {...fixture} />);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2026, 11, 28, 12));
  jump.mockClear();
  go.mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the phone drawer over the scrolled month grid", () => {
  it("week, year and search each carry the shown month's first", () => {
    draw("2026-12-28");
    fireEvent.click(screen.getByRole("button", { name: "view.week" }));
    expect(go).toHaveBeenLastCalledWith({ place: "week", sub: "2027-02-01" });
    fireEvent.click(screen.getByRole("button", { name: "view.year" }));
    expect(go).toHaveBeenLastCalledWith({ place: "year", sub: "2027-02-01" });
    fireEvent.click(screen.getByRole("button", { name: "search" }));
    expect(go).toHaveBeenLastCalledWith({ place: "calsearch", sub: "2027-02-01" });
    expect(jump).not.toHaveBeenCalled();
  });

  it("year keeps a route day of the shown month", () => {
    draw("2027-02-14");
    fireEvent.click(screen.getByRole("button", { name: "view.year" }));
    expect(go).toHaveBeenCalledWith({ place: "year", sub: "2027-02-14" });
  });
});
