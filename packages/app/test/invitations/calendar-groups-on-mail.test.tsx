/** @vitest-environment jsdom */
/**
 * A rerender with fresh display words and a new empty mail list must not expand the calendar again: the groups only
 * depend on the calendar's inputs and the horizon.
 */
import { cleanup, renderHook } from "@testing-library/react";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import type { CalendarPort } from "@ohmail/app-logic/calendar";
import type { CalendarAnswer } from "@ohmail/wire";
import type { InvitationRow } from "@ohmail/app-logic/calendar/invitations";
import { useInvitations } from "../../src/invitations/use-invitations.js";

const { box, port, sources, expand } = vi.hoisted(() => {
  const box = {
    groups: { toAnswer: [] as InvitationRow[], answered: [] as InvitationRow[], waiting: 0 },
    mailed: [] as InvitationRow[],
    calls: [] as number[],
  };
  const sources = {
    events: [] as unknown[],
    calendars: [] as unknown[],
    connections: new Map() as Map<unknown, unknown>,
    last: null as null | { events: unknown[]; calendars: unknown[]; connections: Map<unknown, unknown> },
  };
  const port = { daysAhead: 30 } as { daysAhead: number; held: () => { window: { daysAhead: number } } };
  port.held = () => ({ window: { daysAhead: port.daysAhead } });
  const expand = vi.fn((args: { daysAhead: number }) => {
    box.calls.push(args.daysAhead);
    return box.groups;
  });
  return { box, port, sources, expand };
});

vi.mock("../../src/frame/commands.js", async () => {
  const { NONE } = await import("../../src/host/contract.js");
  return {
    useFrame: () => ({
      host: { reads: { mailboxes: NONE }, capabilities: { products: "calendar" } },
    }),
  };
});
vi.mock("@ohmail/app-logic/reading", () => ({ usePresentedMirror: () => null }));
vi.mock("../../src/calendar/where.js", () => ({
  useSources: () =>
    (sources.last = {
      events: sources.events,
      calendars: sources.calendars,
      connections: sources.connections,
    }),
}));
vi.mock("@ohmail/app-logic/calendar/invitations", () => ({
  invitationsInWindow: expand,
  letterInvitations: () => box.mailed,
}));
vi.mock("../../src/text/index.js", () => ({ useLocale: () => "en", useTimeZone: () => "Europe/Zurich" }));
vi.mock("@ohmail/app-logic/session/day-clock", () => ({ useDayClock: () => undefined }));

const row = (title: string, day: string, startMinute: number, answer: CalendarAnswer): InvitationRow =>
  ({ title, day, answer, when: { first: day, startMinute } }) as unknown as InvitationRow;

const open = () => renderHook(() => useInvitations(port as unknown as CalendarPort));

beforeEach(() => {
  box.groups = { toAnswer: [], answered: [], waiting: 0 };
  box.mailed = [];
  box.calls = [];
  port.daysAhead = 30;
  sources.last = null;
  vi.spyOn(Date, "now").mockReturnValue(Date.UTC(2026, 10, 16, 12, 0, 0));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("mail and words change while the calendar holds the same", () => {
  it("expands once while only the sources wrapper and the letters change", () => {
    const hook = open();
    expect(hook.result.current?.groups.waiting).toBe(0);
    box.mailed = [row("Visit", "2026-11-17", 600, "none")];
    hook.rerender();
    expect(box.calls).toEqual([30]);
    expect(hook.result.current?.groups.waiting).toBe(1);
    expect(hook.result.current?.sources).toBe(sources.last);
  });

  it("expands again when the horizon moves", () => {
    const hook = open();
    port.daysAhead = 60;
    hook.rerender();
    expect(box.calls).toEqual([30, 60]);
    expect(hook.result.current?.groups.waiting).toBe(0);
  });
});
