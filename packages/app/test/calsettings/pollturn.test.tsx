/** @vitest-environment jsdom */
/**
 * A check that becomes due while the accounts pane stays open: the row's wake turns it Overdue on its own, and not
 * before this device had an answer from after it fell due.
 */
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarSettingsWire } from "@ohmail/app-logic/calendar";
import type { CalendarConnectionRecord } from "@ohmail/wire";
import type { ComponentType } from "react";
import words from "../../messages/calsettings.en.json" with { type: "json" };
import { calendarAccountsPane } from "../../src/calsettings/index.js";
import type { CalendarPlaceId, PaneProps, PlaceEntry } from "../../src/frame/contract.js";
import type { None } from "../../src/host/index.js";
import type { PaneBodyProps } from "../../src/settings/contract.js";
import { connectionRecord, mirror, mountFrame, NONE, setupPort } from "../calsetup/world.js";

beforeEach(() => {
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const SAID: CalendarSettingsWire = {
  enabledAt: "2026-11-01T08:00:00.000Z",
  secondZone: null,
  weekNumbers: false,
  dayFromMinute: null,
  dayToMinute: null,
  newEventsCalendarId: "cal-1",
};
const MORNING = "2026-11-20T09:30:00.000Z";
const DUE_AT_NINE = "2026-11-20T09:00:00.000Z";
const DUE_AT_NINE_ONE = "2026-11-20T09:01:00.000Z";
const LAST_SYNC = "2026-11-20T08:59:00.000Z";
const OVERDUE = words.calsettings.accounts.overdueDetail;

/** A pane's body standing as the calendar's settings place, in the frame. */
function paneAt(Body: ComponentType<PaneBodyProps>): PlaceEntry {
  return {
    id: "calsettings",
    body: "calsettings",
    rail: null,
    panes: { kind: "wide", Wide: ({ plan }: PaneProps) => <Body plan={plan} keysHere /> },
  };
}

/** Every place of the calendar empty, except the one where the accounts pane stands. */
const PLACES: Record<CalendarPlaceId, PlaceEntry | None> = {
  week: NONE,
  day: NONE,
  month: NONE,
  year: NONE,
  agenda: NONE,
  calsearch: NONE,
  frommail: NONE,
  calsettings: paneAt(calendarAccountsPane.Body),
};

/** The state word a row shows, read from the drawn tag. */
const stateWord = (row: string) =>
  document.querySelector(`[data-calendar-account="${row}"] .oh-tag`)?.textContent;

/**
 * The accounts pane mounted with the given accounts, at the morning of the day the checks are due; `heardAt` is when
 * the device last had a complete answer, just now unless it is named.
 */
async function mounted(rows: Record<string, Partial<CalendarConnectionRecord>>, heardAt?: string) {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(MORNING));
  const w = mirror(SAID);
  for (const [id, over] of Object.entries(rows)) w.put("calendar_connection", id, connectionRecord(over));
  if (heardAt) w.heard(heardAt);
  mountFrame(
    "#/cal/calendars",
    w,
    setupPort(async () => ["caldav"], { check: "none" }),
    {
      entry: { places: PLACES },
    },
  );
  await act(async () => undefined);
  return w;
}

describe("The overdue check while the pane stays open", () => {
  it("turns Overdue on its own one millisecond after the check falls due", async () => {
    await mounted({ "conn-1": { lastSyncedAt: LAST_SYNC, nextPollAt: DUE_AT_NINE, errorCode: null } });
    expect(stateWord("conn-1")).toBe("In step");
    act(() => vi.advanceTimersByTime(1));
    expect(stateWord("conn-1")).toBe("Overdue");
  });

  it("keeps a later account at In step until its own check falls due", async () => {
    await mounted({
      "conn-1": { lastSyncedAt: LAST_SYNC, nextPollAt: DUE_AT_NINE, errorCode: null },
      "conn-2": { id: "conn-2", lastSyncedAt: LAST_SYNC, nextPollAt: DUE_AT_NINE_ONE, errorCode: null },
    });
    act(() => vi.advanceTimersByTime(1));
    expect(stateWord("conn-1")).toBe("Overdue");
    expect(stateWord("conn-2")).toBe("In step");
    act(() => vi.advanceTimersByTime(60_000));
    expect(stateWord("conn-2")).toBe("Overdue");
  });

  it("stays In step, row and detail, until the device has an answer from after the check", async () => {
    const w = await mounted(
      { "conn-1": { lastSyncedAt: LAST_SYNC, nextPollAt: DUE_AT_NINE, errorCode: null } },
      LAST_SYNC,
    );
    fireEvent.click(document.querySelector('[data-calendar-account="conn-1"] .oh-accountrow-head button')!);
    await act(async () => undefined);
    act(() => vi.advanceTimersByTime(60_000));
    expect(stateWord("conn-1")).toBe("In step");
    expect(screen.queryByText(OVERDUE)).toBeNull();
    act(() => w.heard(new Date(Date.now()).toISOString()));
    expect(stateWord("conn-1")).toBe("Overdue");
    expect(screen.getByText(OVERDUE)).toBeTruthy();
  });
});
