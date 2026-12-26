/** @vitest-environment jsdom */
/** The accounts pane names no default calendar for new events until the settings answer has arrived. */
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarSettingsWire } from "@ohmail/app-logic/calendar";
import { calendarAccountsPane } from "../../src/calsettings/index.js";
import type { ComponentType } from "react";
import type { CalendarPlaceId, PaneProps, PlaceEntry } from "../../src/frame/contract.js";
import type { None } from "../../src/host/index.js";
import type { PaneBodyProps } from "../../src/settings/contract.js";
import {
  calendarRecord,
  connectionRecord,
  mirror,
  mountFrame,
  NONE,
  setupPort,
  UPDATED,
} from "../calsetup/world.js";

beforeEach(() => {
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(cleanup);

const MARK = "New events go here";
const said = (newEventsCalendarId: string | null): CalendarSettingsWire => ({
  enabledAt: UPDATED,
  secondZone: null,
  weekNumbers: false,
  dayFromMinute: null,
  dayToMinute: null,
  newEventsCalendarId,
});

function paneAt(Body: ComponentType<PaneBodyProps>): PlaceEntry {
  return {
    id: "calsettings",
    body: "calsettings",
    rail: null,
    panes: { kind: "wide", Wide: ({ plan }: PaneProps) => <Body plan={plan} keysHere /> },
  };
}
function emptyPlaces(): Record<CalendarPlaceId, PlaceEntry | None> {
  return {
    week: NONE,
    day: NONE,
    month: NONE,
    year: NONE,
    agenda: NONE,
    calsearch: NONE,
    frommail: NONE,
    calsettings: NONE,
  };
}
const openAll = () => {
  for (const row of screen
    .getAllByRole("button", { expanded: false })
    .filter((b) => b.closest(".oh-accountrow-head")))
    fireEvent.click(row);
};

function mount(pending: Promise<CalendarSettingsWire>) {
  const w = mirror();
  w.put("calendar_connection", "conn-1", connectionRecord());
  w.put("calendar", "cal-1", calendarRecord());
  w.put("calendar", "cal-2", calendarRecord({ id: "cal-2", name: "Home" }));
  vi.spyOn(w.port, "settings").mockReturnValue(pending);
  const places = { ...emptyPlaces(), calsettings: paneAt(calendarAccountsPane.Body) };
  mountFrame(
    "#/cal/calendars",
    w,
    setupPort(async () => ["caldav"]),
    { entry: { places } },
  );
}
const rowOf = () => screen.getByTitle(MARK).closest(".oh-calrow");

describe("the default calendar while settings load", () => {
  it("names nothing before the answer, then the answer's calendar", async () => {
    let settle!: (answer: CalendarSettingsWire) => void;
    const waiting = new Promise<CalendarSettingsWire>((done) => {
      settle = done;
    });
    mount(waiting);
    openAll();
    expect(screen.getByText("Studio")).toBeTruthy();
    expect(screen.getByText("Home")).toBeTruthy();
    expect(screen.queryByTitle(MARK)).toBeNull();
    await act(async () => settle(said("cal-2")));
    expect(rowOf()?.textContent).toContain("Home");
  });
  it("keeps the first writable calendar when the answer holds no preference", async () => {
    mount(Promise.resolve(said(null)));
    openAll();
    await vi.waitFor(() => expect(screen.queryByTitle(MARK)).not.toBeNull());
    expect(rowOf()?.textContent).toContain("Studio");
  });
});
