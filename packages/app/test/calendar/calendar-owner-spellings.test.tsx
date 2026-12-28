/** @vitest-environment jsdom */
/** Two accounts hold spellings that read alike; both menu labels must name the account. */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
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

afterEach(cleanup);

function connection(id: string, label: string): CalendarConnectionRecord {
  return {
    id,
    label,
    provider: "google",
    status: "active",
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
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
    connections: [connection("a", "Home"), connection("b", "Studio")],
    calendars,
    tones: new Map(),
    eventsOn: () => 0,
  } as unknown as CalendarMirror;
}

function itemsOf() {
  state.mirror = mirrorWith([
    calendar("cafe-a", "a", "Café"),
    calendar("cafe-b", "b", "Cafe\u0301"),
    calendar("travel-a", "a", "Travel"),
  ]);
  const { result } = renderHook(() => useRailCalendars());
  return result.current.rows.flatMap((row) => row.calendars);
}

describe("the rail tells calendars apart when two spellings read alike", () => {
  it("names each twin with its account and keeps the raw name", () => {
    const items = itemsOf();
    const plain = items.find((item) => item.id === "cafe-a");
    const accented = items.find((item) => item.id === "cafe-b");
    expect(plain?.name).toBe("Café");
    expect(plain?.menuLabel).toBe("Café · Home");
    expect(plain?.switchLabel).toBe("Show Café · Home");
    expect(accented?.name).toBe("Cafe\u0301");
    expect(accented?.menuLabel).toBe("Cafe\u0301 · Studio");
    expect(accented?.switchLabel).toBe("Show Cafe\u0301 · Studio");
  });

  it("leaves a calendar without a twin alone", () => {
    const travel = itemsOf().find((item) => item.id === "travel-a");
    expect(travel?.menuLabel).toBeUndefined();
    expect(travel?.switchLabel).toBe("Show Travel");
  });
});
