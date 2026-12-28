/** @vitest-environment jsdom */
/** Each rail row's action button speaks the account's own name; the tip keeps the way. */
import { renderHook } from "@testing-library/react";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import type { CalendarConnectionRecord } from "@ohmail/wire";
import type { CalendarMirror } from "../../src/calsetup/index.js";
import { useRailCalendars } from "../../src/calendar/use-rail-calendars.js";

const state = vi.hoisted(() => ({
  mirror: null as CalendarMirror | null,
  remove: vi.fn(),
}));

vi.mock("../../src/calsetup/index.js", async (o) => {
  const { NONE } = await import("../../src/host/index.js");
  return {
    ...o,
    useCalendarMirror: () => state.mirror,
    useSetupPort: () => ({ remove: state.remove, setCalendar: NONE, check: NONE }),
  };
});
vi.mock("../../src/frame/commands.js", async (o) => ({ ...o, useReport: () => () => undefined }));
vi.mock("../../src/calsettings/settings-read.js", async (o) => ({ ...o, useCalendarSettings: () => ({}) }));
vi.mock("../../src/calendar/check.js", async (o) => ({ ...o, useCalendarCheck: () => null }));
vi.mock("../../src/calendar/patterns.js", async (o) => ({ ...o, useMailPatterns: () => false }));
vi.mock("../../src/text/index.js", async (o) => ({
  ...o,
  useText: () =>
    Object.assign((key: string) => (key === "way.google" ? "Google" : key), {
      rich: () => null,
      has: () => false,
    }),
}));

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
  };
}

function mirrorWith(connections: readonly CalendarConnectionRecord[]): CalendarMirror {
  return {
    port: null,
    connections,
    calendars: [],
    tones: new Map(),
    eventsOn: () => 0,
  } as unknown as CalendarMirror;
}

function actionProps(row: { action?: unknown }): { label: string; tip?: string } {
  return (row.action as ReactElement<{ label: string; tip?: string }>).props;
}

describe("the rail's account action names the account, not just its way", () => {
  const withThree = () => {
    state.mirror = mirrorWith([
      connection("a", "Home", "1"),
      connection("b", "Studio", "2"),
      connection("c", "", "3"),
    ]);
    return renderHook(() => useRailCalendars());
  };

  it("names each account on its action button", () => {
    const { result } = withThree();
    const labels = result.current.rows.map((row) => actionProps(row).label);
    expect(labels).toEqual(["Home", "Studio", "Google"]);
  });

  it("keeps the row name and the tip as the way", () => {
    const { result } = withThree();
    for (const row of result.current.rows) {
      const props = actionProps(row);
      expect(row.name).toBe("Google");
      expect(props.tip ?? props.label).toBe("Google");
    }
  });
});
