/**
 * WHAT THE TEST ASKS: closing a date reached from the More menu hands the keys back to the More button;
 * a date opened directly hands them back to its own date button.
 */
/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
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

function fixture(menu: Head["menu"], onOpen: Head["onOpen"], refs: Buttons): Head {
  return {
    menu,
    where: { place: "month", anchor: "2026-12-26", today: "2026-12-26" },
    settings: {},
    port: null,
    anchors: { date: refs.date, more: refs.more, views: refs.views },
    views: [],
    current: "month",
    dated: true,
    desktop: true,
    bar: false,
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

/* The heading buttons live in their own render so they stay connected while the menu closes. */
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

function MenuView({ menu, onOpen, refs }: { menu: Head["menu"]; onOpen: Head["onOpen"]; refs: Buttons }) {
  return <CalendarHeadMenu {...fixture(menu, onOpen, refs)} />;
}

afterEach(() => cleanup());

it("a date reached from the More menu returns the keys to the more button", () => {
  const refs = buttons();
  render(<Headings refs={refs} />);
  act(() => refs.more.current?.focus());
  const onOpen = vi.fn();
  const view = render(<MenuView menu="more" onOpen={onOpen} refs={refs} />);
  fireEvent.click(screen.getByRole("menuitem", { name: "goToDate" }));
  expect(onOpen).toHaveBeenCalledWith("date");
  view.rerender(<MenuView menu="date" onOpen={onOpen} refs={refs} />);
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "date" }));
  const opener = refs.more.current;
  view.unmount();
  expect(document.activeElement).toBe(opener);
});

it("a date opened directly returns the keys to the date button", () => {
  const refs = buttons();
  render(<Headings refs={refs} />);
  act(() => refs.date.current?.focus());
  const view = render(<MenuView menu="date" onOpen={vi.fn()} refs={refs} />);
  const heading = refs.date.current;
  view.unmount();
  expect(document.activeElement).toBe(heading);
});
