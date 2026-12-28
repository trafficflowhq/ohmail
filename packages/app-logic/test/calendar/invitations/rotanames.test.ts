/** The organizer's name is folded once per day asked, not once per letter: a year of shift letters stays quick. */
import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import type { EngineMessage } from "@ohmail/wire";
import { laterWordsOf } from "../../../src/calendar/invitations/index.js";
import { event, OWN } from "./fixtures.js";

const MILA = ["mila", "studio.test"].join("@");
const STRANGER = ["stranger", "studio.test"].join("@");

describe("the organizer name of a year of shift letters is compared once", () => {
  /** The key the letters name for one day of the rota, and the key the calendar asks about. */
  const dayKey = (i: number): string => String(Date.UTC(2026, 0, 1 + i, 8));
  const letter = (id: string, i: number): EngineMessage =>
    ({
      id,
      mailboxId: "box",
      folder: "INBOX",
      from: { address: MILA, name: "Mila" },
      invitation: {
        method: "CANCEL",
        calendarEventId: null,
        uid: "rota",
        recurrenceId: dayKey(i),
        sequence: 1,
        start: "20260101T080000Z",
        startsAt: "2026-01-01T08:00:00.000Z",
        organizer: MILA,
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

  it("Asks about days of the rota and reads the organizer name only a few times", () => {
    const [first, second] = [letter("l0", 0), letter("l1", 1)];
    const record = event("shift", "20260101", {
      uid: "rota",
      sequence: 0,
      myAnswer: "accepted",
      organizer: { address: MILA.toUpperCase(), name: null },
    });
    const reads = { record: 0, invitation: 0 };
    counting(record, "organizer", () => {
      reads.record += 1;
    });
    counting(first.invitation, "organizer", () => {
      reads.invitation += 1;
    });
    counting(second.invitation, "organizer", () => {
      reads.invitation += 1;
    });
    const words = laterWordsOf([first, second], intlZones());
    reads.record = 0;
    reads.invitation = 0;
    const ask = (i: number) => words(record, dayKey(i), "box");
    expect(ask(0)).toMatchObject({ letter: "l0", cancelled: true });
    expect(ask(1)).toMatchObject({ letter: "l1", cancelled: true });
    expect(ask(2)).toBeNull();
    // One fold of the record's organizer per day asked; none of the letters' organizers.
    expect(reads.record).toBeLessThanOrEqual(3);
    expect(reads.invitation).toBe(0);
    // A copy of the record with another organizer is not the person's letters: it says nothing.
    const other = event("shift", "20260101", {
      uid: "rota",
      sequence: 0,
      myAnswer: "accepted",
      organizer: { address: STRANGER, name: null },
    });
    expect(words(other, dayKey(0), "box")).toBeNull();
  });
});
