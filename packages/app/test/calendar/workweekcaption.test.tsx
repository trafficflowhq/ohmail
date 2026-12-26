/**
 * WHAT THE TEST ASKS: with weekends hidden, the week head must name the days the week actually shows
 * (Monday to Friday), not the whole Sunday-to-Saturday week, in all three places the dates are said.
 */
/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { type ComponentProps } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { dayOfIso, weekTitle } from "@ohmail/app-logic/calendar";
import { CalendarFrameHead } from "../../src/calendar/CalendarFrameHead.js";

vi.mock("@ohmail/ui/calendar", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ohmail/ui/calendar")>();
  return {
    ...actual,
    CalendarHead: (props: { title: string; shortTitle?: string; goTo?: { label: string } }) => (
      <div data-testid="head">{[props.title, props.shortTitle, props.goTo?.label].join("|")}</div>
    ),
  };
});
vi.mock("../../src/invitations/index.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/invitations/index.js")>()),
  useInvitations: () => null,
}));
vi.mock("../../src/calendar/CalendarKeys.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/calendar/CalendarKeys.js")>()),
  useCalendarNavigationKeys: () => {},
}));
vi.mock("../../src/text/index.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/text/index.js")>()),
  useLocale: () => "en",
  useText: () => (key: string, vars?: { date?: string }) => vars?.date ?? key,
}));

function headProps(weekends: boolean) {
  return {
    where: {
      place: "week",
      anchor: "2026-12-29",
      anchorDay: dayOfIso("2026-12-29"),
      today: "2026-12-29",
    },
    route: { place: "week", words: {}, open: null },
    plan: {
      size: "medium",
      short: false,
      pointer: "fine",
      device: "desktop",
      pose: null,
      rail: "icons",
      columns: 1,
      handles: false,
    },
    agendaPanel: { visible: false, toggle: () => {} },
    go: () => {},
    commands: { go: () => {} },
    keysHere: false,
    settings: { weekStart: 6, weekends, weekNumbers: false },
    port: {},
    monthRun: null,
    onToday: () => {},
  } as unknown as ComponentProps<typeof CalendarFrameHead>;
}

afterEach(cleanup);

it("names the days the week shows when weekends are hidden", () => {
  const view = render(<CalendarFrameHead {...headProps(false)} />);
  const said = weekTitle("2026-12-28", "2027-01-01", "en", "2026");
  expect(view.getByTestId("head").textContent).toBe([said, said, said].join("|"));
});

it("names all seven days when weekends show", () => {
  const view = render(<CalendarFrameHead {...headProps(false)} />);
  view.rerender(<CalendarFrameHead {...headProps(true)} />);
  const said = weekTitle("2026-12-27", "2027-01-02", "en", "2026");
  expect(view.getByTestId("head").textContent).toBe([said, said, said].join("|"));
});
