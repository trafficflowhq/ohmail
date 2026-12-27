/**
 * WHAT THE TEST ASKS: after scrolling to another month, the date menu opens on the month the view shows:
 * its first day when it is a scrolled month, today when it is this month, and the picked day otherwise.
 */
/** @vitest-environment jsdom */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { type ComponentProps } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { dayOfIso } from "@ohmail/app-logic/calendar";
import { CalendarFrameHead } from "../../src/calendar/CalendarFrameHead.js";

vi.mock("@ohmail/ui/calendar", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ohmail/ui/calendar")>();
  return {
    ...actual,
    CalendarHead: (props: { goTo?: { onPress: () => void } }) => (
      <button type="button" data-testid="head" onClick={props.goTo?.onPress} />
    ),
  };
});
vi.mock("../../src/calendar/CalendarHeadMenu.js", () => ({
  CalendarHeadMenu: (props: { where: { anchor: string } }) => (
    <div data-testid="menu-where">{props.where.anchor}</div>
  ),
}));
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
  useText: () => (key: string) => key,
}));

function headProps(month: string) {
  return {
    where: {
      place: "month",
      anchor: "2026-10-08",
      anchorDay: dayOfIso("2026-10-08"),
      today: "2026-12-27",
    },
    route: { place: "month", sub: "2026-10-08", words: {}, open: null },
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
    settings: { weekStart: 6, weekends: true, weekNumbers: false },
    port: {},
    monthRun: { month },
    onToday: () => {},
  } as unknown as ComponentProps<typeof CalendarFrameHead>;
}

afterEach(cleanup);

function openDateMenu(month: string) {
  const view = render(<CalendarFrameHead {...headProps(month)} />);
  fireEvent.click(view.getByTestId("head"));
  return view.getByTestId("menu-where").textContent;
}

it("opens on the first day of the month scrolled to", () => {
  expect(openDateMenu("2027-02")).toBe("2027-02-01");
});

it("opens on today when the month shown is this month", () => {
  expect(openDateMenu("2026-12")).toBe("2026-12-27");
});

it("keeps the picked day when the month shown is the route's", () => {
  expect(openDateMenu("2026-10")).toBe("2026-10-08");
});
