/** A busy meeting id answers for one day alone where every letter names a day: one day asked reads no other day's letter. */
import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import type { EngineMessage } from "@ohmail/wire";
import { laterWordsOf } from "../../../src/calendar/invitations/index.js";
import { event, OWN } from "./fixtures.js";

const DUTY = ["duty", "studio.test"].join("@");

describe("a day of a rota reads only its own day's letters", () => {
  /** The key the letters name for one day of the rota, and the key the calendar asks about. */
  const dayKey = (i: number): string => String(Date.UTC(2026, 0, 1 + i, 8));
  const letter = (id: string, over: { recurrenceId: string; sequence: number }): EngineMessage =>
    ({
      id,
      mailboxId: "box",
      folder: "INBOX",
      from: { address: DUTY, name: "Duty" },
      invitation: {
        method: "CANCEL",
        calendarEventId: null,
        uid: "rota",
        recurrenceId: over.recurrenceId,
        sequence: over.sequence,
        start: "20260101T080000Z",
        startsAt: "2026-01-01T08:00:00.000Z",
        organizer: DUTY,
        invitedAddress: OWN,
        answer: null,
        answeredAt: null,
      },
    }) as EngineMessage;
  /** A getter over the given field: every read is counted, the value stays the same. */
  const counting = <T extends object>(target: T, field: keyof T & string, onRead: () => void): void => {
    const held = target[field];
    Object.defineProperty(target, field, {
      get: () => {
        onRead();
        return held;
      },
      enumerable: true,
      configurable: true,
    });
  };
  const record = event("shift", "20260101", {
    uid: "rota",
    sequence: 0,
    myAnswer: "accepted",
    organizer: { address: DUTY.toUpperCase(), name: null },
  });

  it("Asks about one day of the rota and reads no letter of another day", () => {
    const [first, second] = [
      letter("l0", { recurrenceId: dayKey(0), sequence: 1 }),
      letter("l1", { recurrenceId: dayKey(1), sequence: 1 }),
    ];
    const words = laterWordsOf([first, second], intlZones());
    let otherDay = 0;
    counting(second, "mailboxId", () => {
      otherDay += 1;
    });
    expect(words(record, dayKey(0), "box")).toMatchObject({ letter: "l0", cancelled: true });
    expect(otherDay).toBe(0);
    expect(words(record, dayKey(2), "box")).toBeNull();
  });

  it("A letter for the whole series still reaches a day of the series", () => {
    const [first, second] = [
      letter("l0", { recurrenceId: dayKey(0), sequence: 1 }),
      letter("l1", { recurrenceId: "", sequence: 2 }),
    ];
    const words = laterWordsOf([first, second], intlZones());
    expect(words(record, dayKey(2), "box")).toMatchObject({ letter: "l1", cancelled: true });
  });
});
