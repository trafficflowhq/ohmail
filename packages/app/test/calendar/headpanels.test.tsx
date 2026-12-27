/**
 * WHAT THE TEST ASKS: the Go to date and hours commands in the More menu say, for keyboard readers, that they open
 * a dialog, while today stays a plain command and goToDate still asks for the date.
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
  useText: () => (key: string) => key,
}));

type Head = ComponentProps<typeof CalendarHeadMenu>;
type Buttons = Record<"date" | "more" | "views", RefObject<HTMLButtonElement | null>>;
const noop = () => {};
const blank = (): RefObject<HTMLButtonElement | null> => ({ current: null });
const buttons = (): Buttons => ({ date: blank(), more: blank(), views: blank() });

function fixture(onOpen: Head["onOpen"], refs: Buttons): Head {
  return {
    menu: "more",
    where: { place: "week", anchor: "2026-12-26" },
    settings: { hours: { from: 360, to: 1320 } },
    port: null,
    anchors: { date: refs.date, more: refs.more, views: refs.views },
    views: [],
    current: "week",
    dated: true,
    desktop: false,
    bar: true,
    toDate: noop,
    goToView: noop,
    select: noop,
    search: noop,
    today: noop,
    step: noop,
    agenda: noop,
    invitations: noop,
    openSettings: noop,
    onOpen,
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

it("goToDate and hours each say they open a dialog", () => {
  const refs = buttons();
  render(<Headings refs={refs} />);
  render(<CalendarHeadMenu {...fixture(noop, refs)} />);
  expect(screen.getByRole("menuitem", { name: "goToDate" }).getAttribute("aria-haspopup")).toBe("dialog");
  expect(screen.getByRole("menuitem", { name: /view\.hours/ }).getAttribute("aria-haspopup")).toBe("dialog");
});

it("today stays a plain command and goToDate asks for the date", () => {
  const refs = buttons();
  const onOpen = vi.fn();
  render(<Headings refs={refs} />);
  render(<CalendarHeadMenu {...fixture(onOpen, refs)} />);
  expect(screen.getByRole("menuitem", { name: "today" }).getAttribute("aria-haspopup")).toBeNull();
  fireEvent.click(screen.getByRole("menuitem", { name: "goToDate" }));
  expect(onOpen).toHaveBeenCalledTimes(1);
  expect(onOpen).toHaveBeenCalledWith("date");
});
