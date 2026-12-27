/** A delegated meeting stays in the Answered list: any answer that is not "none" answers, not just the three. */
import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import type { EventWithWrites } from "@ohmail/client-engine/calendar-acts";
import { invitationsInWindow } from "../../../src/calendar/invitations/index.js";
import { OWN, ZURICH, calendarOf, connection, invitation } from "./fixtures.js";

const zones = intlZones();
const IDS = ["delegated", "none", "accepted"] as const;
const conn = connection();

const groups = invitationsInWindow({
  events: IDS.map((id): EventWithWrites => ({
    record: invitation(id, "20261118", { myAnswer: id }),
    waiting: null,
    refusal: null,
    refusedWriteId: null,
  })),
  calendars: [calendarOf()],
  connections: new Map([[conn.id, conn]]),
  ownAddresses: [OWN],
  todayKey: "2026-11-16",
  zone: ZURICH,
  zones,
  daysAhead: 15,
});

describe("a delegated seat in the groups", () => {
  it("counts a delegated meeting under Answered, not under To answer", () => {
    // Same day and time: the engine orders occurrences by their uid, so accepted stands first.
    expect(groups?.answered.map((r) => r.answer)).toEqual(["accepted", "delegated"]);
  });

  it("leaves only the unanswered one to answer, nothing cancelled or unsupported", () => {
    expect(groups?.toAnswer.map((r) => r.answer)).toEqual(["none"]);
    expect(groups?.waiting).toBe(1);
    expect(groups?.changed).toEqual([]);
    expect(groups?.unsupported).toEqual([]);
  });
});
