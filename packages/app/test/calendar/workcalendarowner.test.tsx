/** @vitest-environment jsdom */
/** Two accounts each hold Work; both menu buttons must name the account, the switch keeps its label. */
import { cleanup, render, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CalendarConnectionRecord, CalendarRecord } from "@ohmail/wire";
import { CalendarRow } from "@ohmail/ui/calendar";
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

afterEach(cleanup);
function connection(id: string, label: string, day: string): CalendarConnectionRecord {
  return {
    id,
    label,
    provider: "google",
    status: "active",
    errorCode: null,
    grantMailboxId: null,
    serverHost: null,
    consentedAt: null,
    lastSyncedAt: null,
    createdAt: `2026-01-0${day}`,
    updatedAt: `2026-01-0${day}`,
  } as CalendarConnectionRecord;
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
  } as CalendarRecord;
}

function mirrorWith(calendars: readonly CalendarRecord[]): CalendarMirror {
  return {
    port: null,
    connections: [connection("a", "Home", "1"), connection("b", "Studio", "2")],
    calendars,
    tones: new Map(),
    eventsOn: () => 0,
  } as unknown as CalendarMirror;
}

function menuButtons(): HTMLButtonElement[] {
  return Array.from(document.querySelectorAll("button[aria-haspopup]"));
}

describe("the menu buttons tell same-named calendars apart by account", () => {
  it("names each menu button with the account and keeps the switch", () => {
    state.mirror = mirrorWith([
      calendar("work-a", "a", "Work"),
      calendar("travel-a", "a", "Travel"),
      calendar("work-b", "b", "Work"),
    ]);
    const { result } = renderHook(() => useRailCalendars());
    render(
      <>
        {result.current.rows.map((row) =>
          row.calendars.map((item) => <CalendarRow key={item.id} {...item} />),
        )}
      </>,
    );
    const work = menuButtons().filter((b) => b.getAttribute("aria-label")?.includes("Work"));
    expect(work.map((b) => b.getAttribute("aria-label"))).toEqual(["Work · Home", "Work · Studio"]);
    for (const b of work) expect(b.textContent).toContain("Work");
    expect(menuButtons().some((b) => b.textContent === "Travel")).toBe(true);
    expect(document.querySelectorAll('button[aria-label="Show Work · Home"]')).toHaveLength(1);
  });
});
