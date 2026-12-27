/** @vitest-environment jsdom */
/** Two subscriptions with no label must still be told apart by their server. */
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { CalendarConnectionRecord, CalendarRecord } from "@ohmail/wire";
import type { CalendarMirror } from "../../src/calsetup/index.js";
import { useRailCalendars } from "../../src/calendar/use-rail-calendars.js";

const state = vi.hoisted(() => ({ mirror: null as CalendarMirror | null }));

vi.mock("../../src/calsetup/index.js", async (o) => {
  const { NONE } = await import("../../src/host/index.js");
  return { ...o, useCalendarMirror: () => state.mirror, useSetupPort: () => NONE };
});
vi.mock("../../src/frame/commands.js", async (o) => ({ ...o, useReport: () => () => undefined }));
vi.mock("../../src/calsettings/settings-read.js", async (o) => ({ ...o, useCalendarSettings: () => ({}) }));
vi.mock("../../src/calendar/check.js", async (o) => ({ ...o, useCalendarCheck: () => null }));
vi.mock("../../src/calendar/patterns.js", async (o) => ({ ...o, useMailPatterns: () => false }));
vi.mock("../../src/text/index.js", async (o) => ({
  ...o,
  useText: () =>
    Object.assign(
      (key: string, values?: Record<string, string>) =>
        key === "accounts.show" ? `Show ${values?.name ?? ""}` : key,
      { rich: () => null, has: () => false },
    ),
}));

function subscription(id: string, label: string, serverHost: string, day: string): CalendarConnectionRecord {
  return {
    id,
    label,
    provider: "ics",
    status: "active",
    errorCode: null,
    grantMailboxId: null,
    serverHost,
    consentedAt: null,
    lastSyncedAt: null,
    createdAt: `2026-01-0${day}`,
    updatedAt: `2026-01-0${day}`,
  };
}

function calendar(id: string, connectionId: string, name: string): CalendarRecord {
  return {
    id,
    connectionId,
    name,
    color: null,
    access: "writer",
    shown: true,
    timeZone: null,
    window: null,
    defaultAlarms: [],
    lastSyncedAt: null,
    errorCode: null,
    updatedAt: "2026-01-01",
  };
}

function mirrorWith(calendars: readonly CalendarRecord[]): CalendarMirror {
  return {
    port: null,
    connections: [
      subscription("east", "", "east.example", "1"),
      subscription("west", "   ", "west.example", "2"),
    ],
    calendars,
    tones: new Map(),
    eventsOn: () => 0,
  } as unknown as CalendarMirror;
}

describe("two subscriptions with no label are told apart by their server", () => {
  it("says which server's Work a switch shows", () => {
    state.mirror = mirrorWith([calendar("work-east", "east", "Work"), calendar("work-west", "west", "Work")]);
    const { result } = renderHook(() => useRailCalendars());
    const labels = result.current.rows.map((row) => row.calendars[0]?.switchLabel);
    expect(labels).toEqual(["Show Work · east.example", "Show Work · west.example"]);
  });

  it("leaves a calendar no other subscription holds as it was", () => {
    state.mirror = mirrorWith([
      calendar("work-east", "east", "Work"),
      calendar("travel-east", "east", "Travel"),
      calendar("work-west", "west", "Work"),
    ]);
    const { result } = renderHook(() => useRailCalendars());
    const east = result.current.rows[0];
    const west = result.current.rows[1];
    expect(east?.calendars.map((item) => item.switchLabel)).toEqual([
      "Show Work · east.example",
      "Show Travel",
    ]);
    expect(east?.calendars.map((item) => item.name)).toEqual(["Work", "Travel"]);
    expect(west?.calendars[0]?.switchLabel).toBe("Show Work · west.example");
  });
});
