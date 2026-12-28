/** @vitest-environment jsdom */
/** Tapping the month tab after scrolling back must jump the grid to today; a switch off the grid carries a date of the shown month. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { CalendarRail } from "../../src/calendar/CalendarRail.js";

const { withExtra, jump, go } = vi.hoisted(() => ({
  withExtra: async (base: unknown, extra: Record<string, unknown>) => ({ ...(base as object), ...extra }),
  jump: vi.fn(),
  go: vi.fn(),
}));

vi.mock("@ohmail/ui/mail", async (o) =>
  withExtra(o, {
    Dock: (p: { readonly places: readonly { readonly id: string; readonly onPress?: () => void }[] }) => (
      <nav aria-label="places">
        {p.places
          .filter((place) => place.id === "month" || place.id === "day")
          .map((place) => (
            <button key={place.id} type="button" onClick={place.onPress}>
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
vi.mock("../../src/month/MonthRunScope.js", async (o) =>
  withExtra(o, { useMonthViewport: () => ({ month: "2027-02", jump }) }),
);
vi.mock("../../src/calendar/check.js", async (o) => withExtra(o, { useCalendarCheck: () => null }));
vi.mock("../../src/calendar/use-new-event.js", async (o) => withExtra(o, { useNewEvent: () => null }));

const MONTH = { place: "month", sub: null, words: {} } as const;
const FEBRUARY = { place: "month", sub: "2027-02-14", words: {} } as const;
type GridRoute = Omit<typeof MONTH, "sub"> & { readonly sub: string | null };
function Drawn({ route, go: press }: { readonly route: GridRoute; readonly go: () => void }) {
  const fixture = {
    plan: {
      size: "compact",
      short: false,
      pointer: "fine",
      device: "phone",
      pose: null,
      rail: "words",
      columns: 2,
      handles: false,
    },
    form: "dock",
    route,
    commands: { go: press },
    switcher: null,
  };
  return <CalendarRail {...(fixture as unknown as ComponentProps<typeof CalendarRail>)} />;
}

beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(Date.UTC(2026, 11, 27, 12));
  jump.mockClear();
  go.mockClear();
});
afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
});

describe("the month tab of a phone with the grid scrolled away", () => {
  it("a press on the month tab jumps the grid back to today", () => {
    render(<Drawn route={MONTH} go={go} />);
    fireEvent.click(screen.getByRole("button", { name: "month" }));
    expect(jump.mock.calls.length).toBe(1);
    expect(jump.mock.calls[0]![0]).toBe("2026-12-27");
    expect(go.mock.calls.length).toBe(1);
    expect(go.mock.calls[0]![0]).toEqual({ place: "month", sub: null });
  });

  it("a switch off the grid with no route date carries the shown month's first", () => {
    render(<Drawn route={MONTH} go={go} />);
    fireEvent.click(screen.getByRole("button", { name: "day" }));
    expect(jump).not.toHaveBeenCalled();
    expect(go.mock.calls.length).toBe(1);
    expect(go.mock.calls[0]![0]).toEqual({ place: "day", sub: "2027-02-01" });
  });

  it("a switch off the grid keeps a route date of the shown month", () => {
    render(<Drawn route={FEBRUARY} go={go} />);
    fireEvent.click(screen.getByRole("button", { name: "day" }));
    expect(go.mock.calls.length).toBe(1);
    expect(go.mock.calls[0]![0]).toEqual({ place: "day", sub: "2027-02-14" });
  });
});
