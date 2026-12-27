/** @vitest-environment jsdom */
/** A failing subscription's rail warning must name the host, like the activity view does. */
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { CalendarConnectionRecord } from "@ohmail/wire";
import type { CalendarMirror } from "../../src/calsetup/index.js";
import { useRailCalendars } from "../../src/calendar/use-rail-calendars.js";

const state = vi.hoisted(() => ({
  lang: "en" as "en" | "de",
  mirror: null as CalendarMirror | null,
  words: {
    en: { way: "Subscription", notice: "{name}: Calendars can’t connect" },
    de: { way: "Abo", notice: "{name}: Kalender nicht erreichbar" },
  },
}));

vi.mock("../../src/calsetup/index.js", async (o) => {
  const { NONE } = await import("../../src/host/index.js");
  return { ...o, useCalendarMirror: () => state.mirror, useSetupPort: () => NONE };
});
vi.mock("../../src/frame/commands.js", async (o) => ({ ...o, useReport: () => () => undefined }));
vi.mock("../../src/calsettings/settings-read.js", async (o) => ({ ...o, useCalendarSettings: () => ({}) }));
vi.mock("../../src/calendar/check.js", async (o) => ({ ...o, useCalendarCheck: () => null }));
vi.mock("../../src/calendar/patterns.js", async (o) => ({ ...o, useMailPatterns: () => true }));
vi.mock("../../src/text/index.js", async (o) => ({
  ...o,
  useText: () =>
    Object.assign(
      (key: string, values?: Record<string, string>) => {
        const dict = state.words[state.lang];
        if (key === "way.ics") return dict.way;
        if (key === "accounts.noticeConnection") return dict.notice.replace("{name}", values?.name ?? "");
        return key;
      },
      { rich: () => null, has: () => false },
    ),
}));

function subscription(id: string, label: string, host: string, day: string): CalendarConnectionRecord {
  return {
    id,
    label,
    provider: "ics",
    status: "failing",
    errorCode: null,
    grantMailboxId: null,
    serverHost: host,
    consentedAt: null,
    lastSyncedAt: null,
    createdAt: `2026-01-0${day}`,
    updatedAt: `2026-01-0${day}`,
  };
}

function mirrorOf(): CalendarMirror {
  return {
    port: null,
    connections: [
      subscription("east", "", "east.example", "1"),
      subscription("west", "   ", "west.example", "2"),
      subscription("club", "Club", "club.example", "3"),
    ],
    calendars: [],
    tones: new Map(),
    eventsOn: () => 0,
  } as unknown as CalendarMirror;
}

function warningsOf(lang: "en" | "de"): (string | undefined)[] {
  state.lang = lang;
  state.mirror = mirrorOf();
  const { result } = renderHook(() => useRailCalendars());
  return result.current.rows.map((row) => row.warning);
}

describe("a failing subscription's rail warning", () => {
  it("names the host in English when the label is empty or spaces", () => {
    expect(warningsOf("en")).toEqual([
      "east.example: Calendars can’t connect",
      "west.example: Calendars can’t connect",
      "Club: Calendars can’t connect",
    ]);
  });

  it("names the host in German when the label is empty or spaces", () => {
    expect(warningsOf("de")).toEqual([
      "east.example: Kalender nicht erreichbar",
      "west.example: Kalender nicht erreichbar",
      "Club: Kalender nicht erreichbar",
    ]);
  });
});
