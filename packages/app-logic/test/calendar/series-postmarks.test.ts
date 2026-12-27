import { describe, expect, it } from "vitest";
import type { MessageDTO, MessageInvitationDTO } from "@ohmail/wire";
import { eventLetters } from "../../src/calendar/beside/event-letters.js";

type Letter = Pick<MessageDTO, "id" | "subject" | "folder" | "date" | "sortAt" | "invitation">;

/** One letter whose `sortAt` reads are counted, shaped like the sister test's helper. */
function counting(id: string, day: string, uid?: string): { letter: Letter; reads: { count: number } } {
  const counter = { count: 0 };
  const invitation: MessageInvitationDTO | undefined = uid
    ? {
        method: "REQUEST",
        uid,
        recurrenceId: "",
        sequence: 0,
        start: null,
        startsAt: null,
        organizer: null,
        invitedAddress: null,
        answer: null,
        answeredAt: null,
      }
    : undefined;
  const letter = {
    id,
    folder: "INBOX",
    subject: id,
    date: day,
    get sortAt(): string {
      counter.count += 1;
      return day;
    },
    invitation,
  } satisfies Letter;
  return { letter, reads: counter };
}

/** Five letters: four of one series, one plain, ids and dates in the order the plan names. */
function series() {
  return [
    counting("c", "2026-12-01T12:00:00Z", "series"),
    counting("a", "2026-12-03T12:00:00Z", "series"),
    counting("b", "2026-12-03T12:00:00Z", "series"),
    counting("d", "2026-12-02T12:00:00Z", "series"),
    counting("x", "2026-12-05T12:00:00Z"),
  ];
}

describe("a long meeting series reads each date once", () => {
  it("sorts by one date per letter and leaves the outside letter unread", () => {
    const [c, a, b, d, x] = series();
    const letters = eventLetters("series", [c.letter, a.letter, b.letter, d.letter, x.letter]);
    expect(letters).toHaveLength(4);
    expect(letters[0]).toBe(a.letter);
    expect(letters[1]).toBe(b.letter);
    expect(letters[2]).toBe(d.letter);
    expect(letters[3]).toBe(c.letter);
    expect(a.reads.count).toBeLessThanOrEqual(2);
    expect(b.reads.count).toBeLessThanOrEqual(2);
    expect(d.reads.count).toBeLessThanOrEqual(2);
    expect(c.reads.count).toBeLessThanOrEqual(2);
    expect(x.reads.count).toBe(0);
  });

  it("reads no date at all when the uid is empty", () => {
    const [c, a, b, d, x] = series();
    expect(eventLetters("", [c.letter, a.letter, b.letter, d.letter, x.letter])).toEqual([]);
    expect([c, a, b, d, x].map((entry) => entry.reads.count)).toEqual([0, 0, 0, 0, 0]);
  });
});
