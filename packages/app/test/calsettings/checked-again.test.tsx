/** @vitest-environment jsdom */
/**
 * A refused check stands for the account as it was at the press. When the account syncs on, the refusal is behind it
 * and the button asks again.
 */
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarSettingsWire } from "@ohmail/app-logic/calendar";
import { calendarAccountsPane } from "../../src/calsettings/index.js";
import type { CalendarPlaceId, PaneProps, PlaceEntry } from "../../src/frame/contract.js";
import type { None } from "../../src/host/index.js";
import type { PaneBodyProps } from "../../src/settings/contract.js";
import type { ComponentType } from "react";
import { calendarRecord, connectionRecord, mirror, mountFrame, NONE, setupPort } from "../calsetup/world.js";

beforeEach(() => {
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(cleanup);

const SAID: CalendarSettingsWire = {
  enabledAt: "2026-11-01T08:00:00.000Z",
  secondZone: null,
  weekNumbers: false,
  dayFromMinute: null,
  dayToMinute: null,
  newEventsCalendarId: "cal-1",
};
const MORNING = "2026-12-25T08:00:00.000Z";
const LATER = "2026-12-25T09:00:00.000Z";

/** A pane's body standing as the calendar's settings place, in the frame. */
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

/** One account at the morning sync, pressed once with a refusal a person must act on. */
async function pressedOnce() {
  const check = vi.fn().mockRejectedValue(Object.assign(new Error("stopped"), { retryable: false }));
  const w = mirror(SAID);
  w.put("calendar_connection", "conn-1", connectionRecord({ lastSyncedAt: MORNING }));
  w.put("calendar", "cal-1", calendarRecord());
  mountFrame(
    "#/cal/calendars",
    w,
    setupPort(async () => ["caldav"], { check }),
    { entry: { places: { ...emptyPlaces(), calsettings: paneAt(calendarAccountsPane.Body) } } },
  );
  await act(async () => undefined);
  const row = screen.getByRole("button", { name: /Studio account/ });
  fireEvent.click(row);
  const line = within(within(row.closest(".oh-accountrow")!).getByRole("group", { name: "Checked" }));
  await act(async () => fireEvent.click(line.getByRole("button", { name: "Check now" })));
  return { w, line, check };
}

describe("Check again after the account catches up", () => {
  it("holds a refusal while the account stands at the same sync time", async () => {
    const { w, line, check } = await pressedOnce();
    expect(line.getByText("Couldn’t check")).toBeTruthy();
    // A new record of the same account, still at the morning sync: the refusal is still its own.
    act(() => w.put("calendar_connection", "conn-1", connectionRecord({ lastSyncedAt: MORNING })));
    expect(line.getByText("Couldn’t check")).toBeTruthy();
    expect(check).toHaveBeenCalledTimes(1);
  });

  it("asks again once the sync time has moved on", async () => {
    const { w, line, check } = await pressedOnce();
    expect(line.getByText("Couldn’t check")).toBeTruthy();
    act(() => w.put("calendar_connection", "conn-1", connectionRecord({ lastSyncedAt: LATER })));
    expect(line.queryByText("Couldn’t check")).toBeNull();
    expect(line.getByRole("button", { name: "Check now" })).toBeTruthy();
    expect(check).toHaveBeenCalledTimes(1);
  });
});

describe("The press only where the server would answer it", () => {
  /** One account at a status, its line opened in the settings' accounts place. */
  async function openedAt(status: "reconnect" | "active" | "failing") {
    const check = vi.fn(async () => undefined);
    const w = mirror(SAID);
    w.put("calendar_connection", "conn-1", connectionRecord({ provider: "google", status }));
    w.put("calendar", "cal-1", calendarRecord());
    mountFrame(
      "#/cal/calendars",
      w,
      setupPort(async () => ["google"], { check }),
      { entry: { places: { ...emptyPlaces(), calsettings: paneAt(calendarAccountsPane.Body) } } },
    );
    await act(async () => undefined);
    const row = screen.getByRole("button", { name: /Studio account/ });
    fireEvent.click(row);
    const line = within(within(row.closest(".oh-accountrow")!).getByRole("group", { name: "Checked" }));
    return { line, check };
  }

  it("keeps the line with its time but no press when the sign-in has ended", async () => {
    const { line } = await openedAt("reconnect");
    expect(line.textContent?.trim()).not.toBe("");
    expect(line.queryByRole("button", { name: "Check now" })).toBeNull();
  });

  for (const status of ["active", "failing"] as const) {
    it(`offers the press at ${status} and asks the port once`, async () => {
      const { line, check } = await openedAt(status);
      await act(async () => fireEvent.click(line.getByRole("button", { name: "Check now" })));
      expect(check).toHaveBeenCalledTimes(1);
      expect(check).toHaveBeenCalledWith("conn-1");
    });
  }
});
