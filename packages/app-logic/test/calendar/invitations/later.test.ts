import { describe, expect, it } from "vitest";
import { eventTimeOf, intlZones, recurrenceKeyOf, recurrenceKeyString } from "@ohmail/cal-core";
import type { CalendarEventRecord, EngineMessage, MessageInvitationDTO } from "@ohmail/wire";
import { laterWordsOf } from "../../../src/calendar/invitations/index.js";
import { event, OWN, ZURICH } from "./fixtures.js";

const MILA = ["mila", "studio.test"].join("@");
const letter = (
  id: string,
  sequence: number,
  over: Partial<MessageInvitationDTO> = {},
  more: Partial<EngineMessage> = {},
) =>
  ({
    id,
    mailboxId: "box",
    folder: "INBOX",
    from: { address: MILA, name: "Mila" },
    invitation: {
      method: "REQUEST",
      calendarEventId: "copy",
      uid: "party",
      recurrenceId: "",
      sequence,
      start: "20261118T140000Z",
      startsAt: "2026-11-18T14:00:00.000Z",
      organizer: MILA,
      invitedAddress: OWN,
      answer: null,
      answeredAt: null,
      ...over,
    },
    ...more,
  }) as EngineMessage;

describe("what a later letter says of an event on the calendar", () => {
  const said = letter("first", 0, { answer: "accepted" });
  const held = event("copy", "20261118");
  const words = (letters: EngineMessage[], record = held) =>
    laterWordsOf(letters, intlZones())(record, null, "box");
  /** The key the calendar generates for one day of a series, as the alerts hand it. */
  const keyOf = (day: string): string => {
    const at = eventTimeOf({ kind: "zoned", value: `${day}T090000`, zone: ZURICH });
    return recurrenceKeyString(recurrenceKeyOf(at!, intlZones()));
  };
  /** An event the person answered, written by the organizer, naming its invitees. */
  const attended = (id: string, over: Partial<CalendarEventRecord> = {}) =>
    event(id, "20261118", {
      uid: id,
      myAnswer: "accepted",
      organizer: { address: MILA, name: null },
      invitees: [{ address: OWN, name: "Ada", role: "required", answer: "accepted" }],
      ...over,
    });
  const wordsAt = (
    letters: EngineMessage[],
    record: CalendarEventRecord,
    key: string | null,
    mailboxId: string | null,
  ) => laterWordsOf(letters, intlZones())(record, key, mailboxId);

  it("tells a change with its new time, and a cancellation, until that letter is answered", () => {
    expect(words([said])).toBeNull();
    const moved = letter("moved", 1, { startsAt: "2026-11-18T15:00:00.000Z" });
    expect(words([said, moved])).toEqual({
      letter: "moved",
      cancelled: false,
      start: { kind: "instant", value: "20261118T150000Z" },
    });
    expect(words([said, letter("moved", 1, { answer: "accepted" })])).toBeNull();
    expect(words([said, moved, letter("off", 2, { method: "CANCEL" })])).toMatchObject({
      letter: "off",
      cancelled: true,
    });
  });

  it("reads a provider's own copy by its name and its revision", () => {
    const own = event("elsewhere", "20261118", {
      uid: "party",
      sequence: 1,
      myAnswer: "accepted",
      organizer: { address: MILA, name: null },
    });
    expect(words([letter("same", 1)], own)).toBeNull();
    expect(words([letter("off", 2, { method: "CANCEL" })], own)).toMatchObject({ cancelled: true });
    expect(words([letter("off", 2, { method: "CANCEL" })], { ...own, myAnswer: null })).toBeNull();
  });

  it("believes the organizer alone, in a letter whose sender was not refused", () => {
    const off = { method: "CANCEL" } as const;
    for (const more of [
      { from: { address: ["eve", "elsewhere.test"].join("@"), name: "Mila" } },
      { folder: "ohmail/Quarantine" },
      { authVerdict: "fail" },
    ] as unknown as Partial<EngineMessage>[])
      expect(words([said, letter("off", 1, off, more)]), JSON.stringify(more)).toBeNull();
  });

  it("Somebody else was uninvited: my meeting still reminds me", () => {
    const off = letter("off", 1, { method: "CANCEL", invitedAddress: "stranger@studio.test" });
    expect(wordsAt([off], attended("party"), null, null)).toBeNull();
  });

  it("The organizer invited me again after cancelling: it reminds me", () => {
    const off = letter("off", 1, { method: "CANCEL", stampedAt: "2026-11-17T09:00:00.000Z" });
    const again = letter("again", 1, { stampedAt: "2026-11-17T10:00:00.000Z" });
    expect(words([off, again])).toMatchObject({ letter: "again", cancelled: false });
    // An older server carries no stamp: the two letters cannot be ordered, and the meeting rings.
    expect(words([letter("off", 1, { method: "CANCEL" }), letter("again", 1)])).toBeNull();
  });

  it("The same after I answered the new invitation", () => {
    const off = letter("off", 1, { method: "CANCEL" });
    const again = letter("again", 2, { answer: "accepted" });
    expect(words([off, again], attended("party"))).toBeNull();
  });

  it("One cancelled day in the organizer's own time zone does not ring, the other days do", () => {
    const series = attended("series", { repeat: { rules: ["FREQ=DAILY"], excluded: [], added: [] } });
    const off = letter("off", 1, {
      method: "CANCEL",
      uid: "series",
      recurrenceId: "Customized Time Zone|20261118T0900|false",
    });
    expect(wordsAt([off], series, keyOf("20261118"), "box")).toMatchObject({ cancelled: true });
    expect(wordsAt([off], series, keyOf("20261119"), "box")).toBeNull();
  });

  it("One moved day says its new time", () => {
    const series = attended("series", { repeat: { rules: ["FREQ=DAILY"], excluded: [], added: [] } });
    const moved = letter("moved", 1, {
      uid: "series",
      recurrenceId: keyOf("20261118"),
      start: "20261118T150000Z",
      startsAt: "2026-11-18T15:00:00.000Z",
    });
    expect(wordsAt([moved], series, keyOf("20261118"), "box")).toMatchObject({
      letter: "moved",
      cancelled: false,
      start: { kind: "instant", value: "20261118T150000Z" },
    });
  });

  it("A right cancellation of the whole meeting still silences it", () => {
    const off = letter("off", 1, { method: "CANCEL" });
    expect(wordsAt([off], attended("party"), null, null)).toMatchObject({ cancelled: true });
  });

  it("A right cancellation of one day still silences that day", () => {
    const series = attended("series", { repeat: { rules: ["FREQ=DAILY"], excluded: [], added: [] } });
    const off = letter("off", 1, { method: "CANCEL", uid: "series", recurrenceId: keyOf("20261118") });
    expect(wordsAt([off], series, keyOf("20261118"), null)).toMatchObject({ cancelled: true });
  });

  it("One day of a series changed from here on is cancelled: the days after it stand", () => {
    const first = keyOf("20261118");
    const second = keyOf("20261119");
    // The record's own id names its first day and draws every later day from it.
    const series = attended("series", {
      recurrenceId: first,
      thisAndFuture: true,
      repeat: { rules: ["FREQ=DAILY"], excluded: [], added: [] },
    });
    const off = letter("off", 1, { method: "CANCEL", uid: "series", recurrenceId: first });
    expect(wordsAt([off], series, first, "box")).toMatchObject({ cancelled: true });
    expect(wordsAt([off], series, second, "box")).toBeNull();
  });

  it("The series was cancelled and called back: the day with a time of its own stands as well", () => {
    const day = keyOf("20261118");
    const moved = attended("series", { recurrenceId: day });
    const off = letter("off", 2, { method: "CANCEL", uid: "series" });
    const back = letter("back", 3, { uid: "series" });
    expect(wordsAt([off], moved, day, "box")).toMatchObject({ cancelled: true });
    expect(wordsAt([off, back], moved, day, "box")).toBeNull();
    // Called off once more, it is off.
    const again = letter("again", 4, { method: "CANCEL", uid: "series" });
    expect(wordsAt([off, back, again], moved, day, "box")).toMatchObject({
      letter: "again",
      cancelled: true,
    });
  });

  it("A cancellation for my second address leaves the invitation I accepted", () => {
    const second = ["second", "studio.test"].join("@");
    const two = attended("two-addresses", {
      invitees: [
        { address: OWN, name: "Ada", role: "required", answer: "accepted" },
        { address: second, name: "Ada", role: "required", answer: "declined" },
      ],
    });
    const offTo = (to: string) =>
      letter("off", 1, { method: "CANCEL", uid: "two-addresses", invitedAddress: to });
    // The calendar cannot tell which of the two invitees is the person's: a letter to one
    // says nothing of the invitation the person answered on the other.
    expect(wordsAt([offTo(second)], two, null, null)).toBeNull();
    expect(wordsAt([offTo(OWN)], two, null, null)).toBeNull();
    // Where the calendar knows the person's invitee, only a letter to that address counts.
    const known = { ...two, hideAttendee: OWN };
    expect(wordsAt([offTo(second)], known, null, null)).toBeNull();
    expect(wordsAt([offTo(OWN)], known, null, null)).toMatchObject({ cancelled: true });
  });

  it("A stamp from the future orders no letters", () => {
    const arrived = "2026-11-17T09:00:00.000Z";
    const again = letter("again", 1, { stampedAt: "2026-11-17T10:00:00.000Z" }, { date: arrived });
    const future = letter(
      "future",
      1,
      { method: "CANCEL", stampedAt: "2099-01-01T00:00:00.000Z" },
      { date: arrived },
    );
    expect(words([future, again])).toBeNull();
    // A stamp later the same day is no lie: it still orders the letters.
    const evening = letter(
      "evening",
      1,
      { method: "CANCEL", stampedAt: "2026-11-17T23:00:00.000Z" },
      { date: arrived },
    );
    expect(words([evening, again])).toMatchObject({ letter: "evening", cancelled: true });
  });

  it("A cancellation stamped after the answer of the same revision still cancels", () => {
    const personal = attended("party", { sequence: 1 });
    const asked = letter("ask", 1, { answer: "accepted", stampedAt: "2026-11-17T09:00:00.000Z" });
    const off = letter("off", 1, { method: "CANCEL", stampedAt: "2026-11-17T10:00:00.000Z" });
    expect(words([asked, off], personal)).toMatchObject({ cancelled: true });
    // Without a stamp on both letters the answer stands and the meeting rings.
    expect(
      words([letter("ask", 1, { answer: "accepted" }), letter("off", 1, { method: "CANCEL" })], personal),
    ).toBeNull();
  });

  it("Two equal cancellations are one decision, not a tie", () => {
    const at = "2026-11-17T09:00:00.000Z";
    const older = letter("ask", 1, { stampedAt: "2026-11-16T09:00:00.000Z" });
    const once = letter("off-1", 1, { method: "CANCEL", stampedAt: at });
    const twice = letter("off-2", 1, { method: "CANCEL", stampedAt: at });
    expect(words([older, once, twice])).toMatchObject({ letter: "off-1", cancelled: true });
    // Equal stamps that do not all cancel are still no answer.
    expect(
      words([letter("ask", 1, { stampedAt: at }), letter("off", 1, { method: "CANCEL", stampedAt: at })]),
    ).toBeNull();
  });
});
