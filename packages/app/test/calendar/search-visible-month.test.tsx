/**
 * WHAT THE TEST ASKS: opening Search from the header carries the day a view switch carries — the month
 * shown's first day when the reader scrolled away, today when that month is this month, the picked day
 * otherwise — so a switch back through Search lands on what is on screen.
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
    CalendarHead: (props: { search?: { onPress: () => void } }) => (
      <button type="button" data-testid="head" onClick={props.search?.onPress} />
    ),
  };
});
vi.mock("../../src/calendar/CalendarHeadMenu.js", () => ({
  CalendarHeadMenu: () => null,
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

function searchGo(month: string) {
  const go = vi.fn();
  render(
    <CalendarFrameHead
      {...({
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
        commands: { go },
        keysHere: false,
        settings: { weekStart: 6, weekends: true, weekNumbers: false },
        port: {},
        monthRun: { month },
        onToday: () => {},
      } as unknown as ComponentProps<typeof CalendarFrameHead>)}
    />,
  );
  fireEvent.click(document.querySelector<HTMLButtonElement>('[data-testid="head"]')!);
  return go;
}

afterEach(cleanup);

it("carries the month scrolled to, so Search lands on its first day", () => {
  const go = searchGo("2027-02");
  expect(go).toHaveBeenCalledTimes(1);
  expect(go.mock.calls[0][0]).toEqual({ place: "calsearch", sub: "2027-02-01" });
});

it("carries nothing when the month shown is this month", () => {
  const go = searchGo("2026-12");
  expect(go.mock.calls[0][0]).toEqual({ place: "calsearch", sub: null });
});

it("keeps the picked day when the month shown is the route's", () => {
  const go = searchGo("2026-10");
  expect(go.mock.calls[0][0]).toEqual({ place: "calsearch", sub: "2026-10-08" });
});
