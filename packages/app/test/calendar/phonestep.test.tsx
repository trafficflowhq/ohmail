/**
 * WHAT THE TEST ASKS: the More menu names the step buttons after the span actually jumped: a one-day week says day,
 * a full week says week.
 */
/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { type ComponentProps, type RefObject } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { CalendarHeadMenu } from "../../src/calendar/CalendarHeadMenu.js";

vi.mock("../../src/calendar/check.js", () => ({ useCalendarCheck: () => null }));
vi.mock("../../src/calendar/CalendarMiniMonth.js", () => ({ CalendarMiniMonth: () => null }));
vi.mock("../../src/calsettings/settings-read.js", () => ({ useCalendarSettings: () => ({}) }));
vi.mock("../../src/keys/ShortcutsMenuItem.js", () => ({ useShortcutsMenu: () => ({}) }));
vi.mock("../../src/text/index.js", () => ({
  useLocale: () => "en",
  useText: () => (key: string, vars?: { unit?: string }) =>
    (key === "stepBefore" || key === "stepAfter") && vars ? `${key} ${vars.unit}` : key,
}));

type Head = ComponentProps<typeof CalendarHeadMenu>;
type Buttons = Record<"date" | "more" | "views", RefObject<HTMLButtonElement | null>>;
const noop = () => {};
const blank = (): RefObject<HTMLButtonElement | null> => ({ current: null });
const buttons = (): Buttons => ({ date: blank(), more: blank(), views: blank() });

function fixture(current: Head["current"], step: Head["step"], refs: Buttons): Head {
  return {
    menu: "more",
    where: { place: "week", anchor: "2026-12-26" },
    settings: { hours: { from: 360, to: 1320 } },
    port: null,
    anchors: { date: refs.date, more: refs.more, views: refs.views },
    views: [],
    current,
    dated: true,
    desktop: false,
    bar: true,
    toDate: noop,
    goToView: noop,
    select: noop,
    search: noop,
    today: noop,
    step,
    agenda: noop,
    invitations: noop,
    openSettings: noop,
    onOpen: noop,
    onClose: noop,
  } as unknown as Head;
}

/* The heading buttons live in their own render so the anchors stay connected while the menu is open. */
function Headings({ refs }: { refs: Buttons }) {
  return (
    <>
      <button ref={refs.date} type="button">
        date
      </button>
      <button ref={refs.more} type="button">
        more
      </button>
      <button ref={refs.views} type="button">
        views
      </button>
    </>
  );
}

afterEach(() => cleanup());

it("a one-day week names the steps day and jumps a day", () => {
  const refs = buttons();
  render(<Headings refs={refs} />);
  const step = vi.fn();
  render(<CalendarHeadMenu {...fixture("day", step, refs)} />);
  expect(screen.getByRole("menuitem", { name: "stepBefore day" })).toBeTruthy();
  fireEvent.click(screen.getByRole("menuitem", { name: "stepAfter day" }));
  expect(step).toHaveBeenCalledWith(1);
});

it("a full week names the steps week", () => {
  const refs = buttons();
  render(<Headings refs={refs} />);
  render(<CalendarHeadMenu {...fixture("week", vi.fn(), refs)} />);
  expect(screen.getByRole("menuitem", { name: "stepBefore week" })).toBeTruthy();
  expect(screen.getByRole("menuitem", { name: "stepAfter week" })).toBeTruthy();
});
