/** @vitest-environment jsdom */
/** On a compact phone the active day tab asks for today; its first press must not send the week's old date. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { CalendarRail } from "../../src/calendar/CalendarRail.js";

const { withExtra } = vi.hoisted(() => ({
  withExtra: async (base: unknown, extra: Record<string, unknown>) => ({ ...(base as object), ...extra }),
}));

vi.mock("@ohmail/ui/mail", async (o) =>
  withExtra(o, {
    Dock: (p: {
      readonly places: readonly {
        readonly id: string;
        readonly current?: boolean;
        readonly onPress?: () => void;
      }[];
    }) => (
      <nav aria-label="places">
        {p.places.map((place) => (
          <button
            key={place.id}
            type="button"
            aria-current={place.current ? "page" : undefined}
            onClick={place.onPress}
          >
            {place.id}
          </button>
        ))}
      </nav>
    ),
  }),
);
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
vi.mock("../../src/calendar/CalendarMiniMonth.js", () => ({ CalendarMiniMonth: () => null }));

function Drawn({ size, go }: { readonly size: "compact" | "expanded"; readonly go: () => void }) {
  const fixture = {
    plan: {
      size,
      short: false,
      pointer: "fine",
      device: "phone",
      pose: null,
      rail: "words",
      columns: 2,
      handles: false,
    },
    form: "dock",
    route: { place: "week", sub: "2026-12-27", words: {} },
    commands: { go },
    switcher: null,
  };
  return <CalendarRail {...(fixture as unknown as ComponentProps<typeof CalendarRail>)} />;
}

afterEach(cleanup);

describe("the current day tab on a phone", () => {
  it("marks the day current where the week has no room, and its first press goes to today", () => {
    const go = vi.fn();
    render(<Drawn size="compact" go={go} />);
    const day = screen.getByRole("button", { name: "day" });
    expect(day.getAttribute("aria-current")).toBe("page");
    expect(screen.queryByRole("button", { name: "week" })).toBeNull();
    fireEvent.click(day);
    expect(go.mock.calls.length).toBe(1);
    expect(go.mock.calls[0]![0]).toEqual({ place: "day", sub: null });
  });

  it("where the week keeps its own tab, the week is current and the day keeps the picked date", () => {
    const go = vi.fn();
    render(<Drawn size="expanded" go={go} />);
    const week = screen.getByRole("button", { name: "week" });
    expect(week.getAttribute("aria-current")).toBe("page");
    fireEvent.click(screen.getByRole("button", { name: "day" }));
    expect(go.mock.calls.length).toBe(1);
    expect(go.mock.calls[0]![0]).toEqual({ place: "day", sub: "2026-12-27" });
  });
});
