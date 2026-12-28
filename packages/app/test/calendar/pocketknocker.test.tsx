/**
 * WHAT THE TEST ASKS: on the phone both invitations controls (the waiting doorbell and the
 * invitations item in the More menu) announce that they open a dialog; on a wider screen they
 * announce no popup at all.
 */
/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { type ComponentProps } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { dayOfIso } from "@ohmail/app-logic/calendar";
import { CalendarFrameHead } from "../../src/calendar/CalendarFrameHead.js";

vi.mock("../../src/calendar/CalendarActivity.js", () => ({ CalendarActivity: () => null }));
vi.mock("../../src/calendar/check.js", () => ({ useCalendarCheck: () => null }));
vi.mock("../../src/calendar/CalendarKeys.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/calendar/CalendarKeys.js")>()),
  useCalendarNavigationKeys: () => {},
}));
vi.mock("../../src/calsettings/settings-read.js", () => ({ useCalendarSettings: () => ({}) }));
vi.mock("../../src/keys/ShortcutsMenuItem.js", () => ({ useShortcutsMenu: () => ({}) }));
vi.mock("../../src/text/index.js", () => ({
  useLocale: () => "en",
  useText: () => (key: string) => key,
}));
vi.mock("../../src/invitations/index.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/invitations/index.js")>()),
  useInvitations: () => ({ groups: { waiting: 2 } }),
}));

function headProps(device: string) {
  return {
    where: {
      place: "month",
      anchor: "2026-12-29",
      anchorDay: dayOfIso("2026-12-29"),
      today: "2026-12-29",
    },
    route: { place: "month", words: {}, open: null },
    plan: {
      size: "medium",
      short: false,
      pointer: "fine",
      device,
      pose: null,
      rail: "icons",
      columns: 1,
      handles: false,
    },
    agendaPanel: { visible: false, toggle: () => {} },
    go: () => {},
    commands: { go: () => {} },
    keysHere: false,
    settings: { weekStart: 6, weekends: false, weekNumbers: false, hours: { from: 360, to: 1320 } },
    port: {},
    monthRun: null,
    onToday: () => {},
  } as unknown as ComponentProps<typeof CalendarFrameHead>;
}

afterEach(cleanup);

it("on the phone the waiting button and the invitations item each say they open a dialog", () => {
  render(<CalendarFrameHead {...headProps("phone")} />);
  const waiting = screen.getByRole("button", { name: "waiting" });
  expect(waiting.getAttribute("aria-haspopup")).toBe("dialog");
  expect(waiting.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(screen.getByRole("button", { name: "more" }));
  expect(screen.getByRole("menuitem", { name: "invitations" }).getAttribute("aria-haspopup")).toBe("dialog");
});

it("on the fold neither invitations control announces a popup", () => {
  render(<CalendarFrameHead {...headProps("fold")} />);
  expect(screen.getByRole("button", { name: "waiting" }).getAttribute("aria-haspopup")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "more" }));
  expect(screen.getByRole("menuitem", { name: "invitations" }).getAttribute("aria-haspopup")).toBeNull();
});
