/** @vitest-environment jsdom */
/**
 * A letter that comes in for some other day must not reorder the calendar's own rows: the merge keeps each input's
 * order and slots the letter beside the rows it falls before, by its day and minute only.
 */
import { cleanup, renderHook } from "@testing-library/react";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import type { CalendarPort } from "@ohmail/app-logic/calendar";
import type { CalendarAnswer } from "@ohmail/wire";
import type { InvitationRow } from "@ohmail/app-logic/calendar/invitations";
import { useInvitations } from "../../src/invitations/use-invitations.js";

const { box, port } = vi.hoisted(() => ({
  box: {
    groups: { toAnswer: [] as InvitationRow[], answered: [] as InvitationRow[], waiting: 0 },
    mailed: [] as InvitationRow[],
  },
  port: { held: () => ({ window: { daysAhead: 30 } }) },
}));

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
  useSources: () => ({ events: [], calendars: [], connections: new Map() }),
}));
vi.mock("@ohmail/app-logic/calendar/invitations", () => ({
  invitationsInWindow: () => box.groups,
  letterInvitations: () => box.mailed,
}));
vi.mock("../../src/text/index.js", () => ({ useLocale: () => "en", useTimeZone: () => "Europe/Zurich" }));
vi.mock("@ohmail/app-logic/session/day-clock", () => ({ useDayClock: () => undefined }));

const row = (title: string, day: string, startMinute: number, answer: CalendarAnswer): InvitationRow =>
  ({ title, day, answer, when: { first: day, startMinute } }) as unknown as InvitationRow;

const open = () => renderHook(() => useInvitations(port as unknown as CalendarPort)).result;

beforeEach(() => {
  box.groups = { toAnswer: [], answered: [], waiting: 0 };
  box.mailed = [];
});
afterEach(() => {
  cleanup();
});

describe("a letter for another day arrives among the invitations", () => {
  it("keeps the calendar's rows in their order and puts the letter after them", () => {
    // Zurich shows 00:45Z then 01:15Z as minutes 165 then 135: the calendar's instant order is not the minute order.
    box.groups = {
      toAnswer: [row("A", "2026-10-25", 165, "none"), row("B", "2026-10-25", 135, "none")],
      answered: [],
      waiting: 2,
    };
    box.mailed = [row("C", "2026-10-26", 600, "none")];
    const current = open();
    expect(current.current?.groups.toAnswer.map((r) => r.title)).toEqual(["A", "B", "C"]);
    expect(current.current?.groups.waiting).toBe(3);
  });

  it("slots an accepted letter between answered rows by day and minute, keeping the waiting count", () => {
    box.groups = {
      toAnswer: [],
      answered: [row("A", "2026-10-25", 540, "accepted"), row("B", "2026-10-25", 660, "accepted")],
      waiting: 0,
    };
    box.mailed = [row("C", "2026-10-25", 600, "accepted")];
    const current = open();
    expect(current.current?.groups.answered.map((r) => r.when?.startMinute)).toEqual([540, 600, 660]);
    expect(current.current?.groups.waiting).toBe(0);
  });
});
