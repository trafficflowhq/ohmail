/**
 * A daily series followed while its answers arrive and its days pass: one row for today carrying the mirrored
 * answer, and nothing at all once the series' last day has gone by.
 */
import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import type { CalendarEventRecord } from "@ohmail/wire";
import { invitationCountOf, invitationsInWindow } from "../../../src/calendar/invitations/index.js";
import { OWN, ZURICH, calendarOf, connection, invitation } from "./fixtures.js";

const zones = intlZones();
const conn = connection();

const ANSWERS = ["none", "accepted", "tentative", "declined"] as const;
const MAILED = [undefined, "accepted", "declined"] as const;

type MyAnswer = (typeof ANSWERS)[number];
type MailAnswer = (typeof MAILED)[number];

/** The series on its first day, five days long, as the mirror holds it on one step. */
function recordWith(myAnswer: MyAnswer, mailAnswer: MailAnswer): CalendarEventRecord {
  return invitation("A", "20261116", {
    endsAt: null,
    repeat: { rules: ["FREQ=DAILY;COUNT=5"], added: [], excluded: [] },
    myAnswer,
    ...(mailAnswer === undefined ? {} : { mailAnswer }),
  });
}

function groupsToday(record: CalendarEventRecord, todayKey: string) {
  return invitationsInWindow({
    events: [{ record, waiting: null, refusal: null, refusedWriteId: null }],
    calendars: [calendarOf()],
    connections: new Map([[conn.id, conn]]),
    ownAddresses: [OWN],
    todayKey,
    zone: ZURICH,
    zones,
    daysAhead: 7,
  })!;
}

/** The plan's draw: one step of a linear congruence, seeded per run. */
function drawOf(seed: number) {
  let s = seed;
  return (n: number) => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return Math.floor((s / 4294967296) * n);
  };
}

describe("a daily invitation through incoming answers and the days that pass", () => {
  it("keeps one row for today with the mirrored answer and the waiting count until the last day goes by", () => {
    for (const seed of [46, 47]) {
      const draw = drawOf(seed);
      let day = 16;
      for (let step = 0; step < 32; step++) {
        if (step === 5 || step === 10 || step === 15 || step === 20 || step === 25) day += 1;
        const todayKey = `2026-11-${String(day).padStart(2, "0")}`;
        const where = `seed ${seed}, step ${step}, today ${todayKey}`;
        let myAnswer: MyAnswer;
        let mailAnswer: MailAnswer;
        if (step <= 2) {
          // Forced starts: unanswered with no mail, then a mailed acceptance, then a provider decline with mail.
          myAnswer = step === 2 ? "declined" : "none";
          mailAnswer = step === 0 ? undefined : "accepted";
        } else {
          myAnswer = ANSWERS[draw(ANSWERS.length)]!;
          mailAnswer = MAILED[draw(MAILED.length)];
        }
        const groups = groupsToday(recordWith(myAnswer, mailAnswer), todayKey);
        expect(groups.changed, where).toEqual([]);
        expect(groups.unsupported, where).toEqual([]);
        expect(groups.waiting, where).toBe(invitationCountOf(groups));
        const mirrored = myAnswer !== "none" ? myAnswer : (mailAnswer ?? "none");
        if (day <= 20) {
          const rows = [...groups.toAnswer, ...groups.answered];
          expect(rows.length, where).toBe(1);
          const row = rows[0]!;
          expect(row.answer, where).toBe(mirrored);
          expect(row.recordId, where).toBe("A");
          expect(row.ref.day, where).toBe(todayKey);
          expect(row.ref.occurrence, where).toBe(String(Date.UTC(2026, 10, day, 8)));
          if (mirrored === "none") {
            expect(groups.toAnswer.length, where).toBe(1);
            expect(groups.answered.length, where).toBe(0);
            expect(groups.waiting, where).toBe(1);
          } else {
            expect(groups.toAnswer.length, where).toBe(0);
            expect(groups.answered.length, where).toBe(1);
            expect(groups.waiting, where).toBe(0);
          }
        } else {
          expect(groups.toAnswer, where).toEqual([]);
          expect(groups.answered, where).toEqual([]);
          expect(groups.waiting, where).toBe(0);
          expect(invitationCountOf(groups), where).toBe(0);
        }
      }
    }
  });
});
