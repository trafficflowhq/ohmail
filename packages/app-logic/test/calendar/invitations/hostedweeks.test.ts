/** Opening Invitations after a refresh with only hosted weekly series skips a year of repeats: no zone offsets read. */
import { describe, expect, it, vi } from "vitest";
import { intlZones, type ZoneSource } from "@ohmail/cal-core";
import type { EventWithWrites } from "@ohmail/client-engine/calendar-acts";
import { invitationsInWindow } from "../../../src/calendar/invitations/model.js";
import { OWN, ZURICH, calendarOf, connection, invitation } from "./fixtures.js";

const conn = connection();
const base = intlZones();
const offsetAt = vi.fn((tzid: string, epochMs: number) => base.offsetAt(tzid, epochMs));
const zones: ZoneSource = { offsetAt };

const wrap = (event: EventWithWrites["record"]): EventWithWrites => ({
  record: event,
  waiting: null,
  refusal: null,
  refusedWriteId: null,
});

const hosted = (id: string, day: string): EventWithWrites =>
  wrap(
    invitation(id, day, {
      organizer: { name: "Ada", address: OWN },
      myAnswer: "accepted",
      endsAt: null,
      repeat: { rules: ["FREQ=WEEKLY"], excluded: [], added: [] },
    }),
  );

const DAYS = ["20261113", "20261114", "20261115", "20261116", "20261117", "20261118"];
const hostedWeeks = DAYS.map((day, i) => hosted(`hosted-${i + 1}`, day));
const outside: EventWithWrites = wrap(invitation("work", "20261118"));

function run(events: EventWithWrites[]) {
  offsetAt.mockClear();
  return invitationsInWindow({
    events,
    calendars: [calendarOf()],
    connections: new Map([[conn.id, conn]]),
    ownAddresses: [OWN],
    todayKey: "2026-11-16",
    zone: ZURICH,
    zones,
    daysAhead: 365,
  });
}

describe("a year of hosted weeks", () => {
  it("leaves only hosted series untouched: empty groups and no zone offset reads", () => {
    expect(run(hostedWeeks)).toEqual({
      toAnswer: [],
      unsupported: [],
      changed: [],
      answered: [],
      waiting: 0,
    });
    expect(offsetAt).not.toHaveBeenCalled();
  });

  it("with one outside invitation, the result matches that invitation alone", () => {
    const mixed = run([...hostedWeeks, outside]);
    expect(mixed).toEqual(run([outside]));
    expect(mixed?.waiting).toBe(1);
    expect(mixed?.toAnswer.map((r) => r.recordId)).toEqual(["work"]);
  });
});
