/** @vitest-environment jsdom */
/** The rail's small month must start its week where the device chose, not on Monday for every setting. */
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps, ReactNode } from "react";
import { weekStartOf } from "@ohmail/app-logic/calendar";
import { CalendarRail } from "../../src/calendar/CalendarRail.js";
import { CalendarMiniMonth } from "../../src/calendar/CalendarMiniMonth.js";
import { CalendarDeviceContext, CALENDAR_DEVICE_START } from "../../src/calsettings/device.js";

const { seen, withExtra } = vi.hoisted(() => ({
  seen: { props: [] as unknown[] },
  withExtra: async (base: unknown, extra: Record<string, unknown>) => ({ ...(base as object), ...extra }),
}));

vi.mock("@ohmail/ui/calendar", async (o) =>
  withExtra(o, { CalendarRail: (p: { readonly mini?: ReactNode }) => <>{p.mini}</> }),
);
vi.mock("../../src/calendar/CalendarMiniMonth.js", () => ({
  CalendarMiniMonth: (p: unknown) => {
    seen.props.push(p);
    return null;
  },
}));
vi.mock("../../src/frame/commands.js", async (o) => {
  const { NONE } = await import("../../src/host/index.js");
  return withExtra(o, { useFrame: () => ({ host: { wires: { calendar: NONE } } }) });
});
vi.mock("../../src/text/index.js", async (o) =>
  withExtra(o, { useText: () => (key: string) => key, useLocale: () => "en", useTimeZone: () => "UTC" }),
);
vi.mock("../../src/calendar/where.js", async (o) => withExtra(o, { useNow: () => Date.UTC(2026, 11, 27) }));
vi.mock("../../src/month/MonthRunScope.js", async (o) => withExtra(o, { useMonthViewport: () => null }));
vi.mock("../../src/calendar/check.js", async (o) => withExtra(o, { useCalendarCheck: () => null }));
vi.mock("../../src/calendar/use-new-event.js", async (o) => withExtra(o, { useNewEvent: () => null }));
vi.mock("../../src/calendar/patterns.js", async (o) => withExtra(o, { useMailPatterns: () => false }));
vi.mock("../../src/calendar/CalendarFirstStep.js", async (o) =>
  withExtra(o, { useCalendarLoading: () => false }),
);
vi.mock("../../src/calendar/use-rail-calendars.js", async (o) =>
  withExtra(o, { useRailCalendars: () => ({ rows: [], shown: 0, all: 0, menu: null }) }),
);

const fixture = {
  plan: {
    size: "expanded",
    short: false,
    pointer: "fine",
    device: "desktop",
    pose: null,
    rail: "words",
    columns: 2,
    handles: false,
  },
  form: "words",
  route: { place: "week", sub: "2026-12-27", words: {} },
  commands: {},
  switcher: null,
  notice: null,
} as unknown as ComponentProps<typeof CalendarRail>;

type MiniProps = ComponentProps<typeof CalendarMiniMonth>;

function Drawn({ weekStart }: { readonly weekStart: 0 | 5 | 6 | null }) {
  const device =
    weekStart === null ? null : { settings: { ...CALENDAR_DEVICE_START, weekStart }, change: () => true };
  return (
    <CalendarDeviceContext.Provider value={device}>
      <CalendarRail {...fixture} />
    </CalendarDeviceContext.Provider>
  );
}

beforeEach(() => {
  seen.props = [];
});
afterEach(cleanup);

describe("the rail's week navigation takes the week the device chose", () => {
  it("passes the chosen week start to the small month, and the anchor stays the picked day", () => {
    const view = render(<Drawn weekStart={6} />);
    const first = seen.props[0] as MiniProps;
    expect(first.weekStart).toBe(6);
    expect(first.anchor).toBe("2026-12-27");
    expect(weekStartOf(first.anchor, first.weekStart)).toBe("2026-12-27");
    view.rerender(<Drawn weekStart={5} />);
    const second = seen.props[1] as MiniProps;
    expect(second.weekStart).toBe(5);
    expect(second.anchor, "the anchor stays the picked day").toBe(first.anchor);
    expect(weekStartOf(second.anchor, second.weekStart)).toBe("2026-12-26");
  });

  it("with no device around, keeps the Monday week", () => {
    render(<Drawn weekStart={null} />);
    const only = seen.props[0] as MiniProps;
    expect(only.weekStart).toBe(0);
    expect(weekStartOf(only.anchor, only.weekStart)).toBe("2026-12-21");
  });
});
