import { describe, expect, it } from "vitest";
import { readQuickEntry } from "../../src/calendar/quick-entry.js";

// A day in early spring, so every July below still lies ahead.
const today = "2026-03-02";
const options = { today };

describe("a span written with its month once", () => {
  it.each([
    ["Holiday July 1 to 15", "Holiday", "2026-07-01", "2026-07-15", [[8, 20]]],
    ["Urlaub 1.7. bis 15.7.", "Urlaub", "2026-07-01", "2026-07-15", [[7, 21]]],
    ["Urlaub 1.7. - 15.7.", "Urlaub", "2026-07-01", "2026-07-15", [[7, 19]]],
    ["Holiday 1st to 15th July", "Holiday", "2026-07-01", "2026-07-15", [[8, 24]]],
  ])("reads %s as a whole span", (line, title, day, endDay, marks) => {
    expect(readQuickEntry(line, options)).toMatchObject({
      title,
      day,
      endDay,
      allDay: true,
      marks,
    });
  });

  it("carries a span over the end of the year", () => {
    expect(readQuickEntry("Urlaub 20.12. bis 3.1.", { today: "2026-03-02" })).toMatchObject({
      title: "Urlaub",
      day: "2026-12-20",
      endDay: "2027-01-03",
      allDay: true,
    });
  });

  it.each([
    // A far end that falls before the near end in the same month is not a span.
    ["Holiday July 15 to 1", "Holiday to 1", "2026-07-15", [[8, 15]]],
    // Numbers that are a time or a room number stay as they are.
    [
      "July 1 from 2 to 3 pm Dentist",
      "Dentist",
      "2026-07-01",
      [
        [0, 6],
        [7, 21],
      ],
    ],
    ["Room 1 to 15 July 3", "Room 1 to 3", "2026-07-15", [[10, 17]]],
  ])("leaves %s alone", (line, title, day, marks) => {
    expect(readQuickEntry(line, options)).toMatchObject({ title, day, marks });
  });

  it.each([
    ["Urlaub 1.7. bis 15.", "Urlaub", "2026-07-01", "2026-07-15"],
    ["Fest 3.7. - 5.", "Fest", "2026-07-03", "2026-07-05"],
    ["Urlaub 1.7. bis 15. August", "Urlaub", "2026-07-01", "2026-08-15"],
    ["Urlaub 20.12. bis 3. Januar", "Urlaub", "2026-12-20", "2027-01-03"],
  ])("reads the end of %s, a day alone in the first one's month", (line, title, day, endDay) => {
    expect(readQuickEntry(line, options)).toMatchObject({ title, day, endDay, allDay: true });
  });

  it.each([
    "Kurs 1.7. bis 15 Uhr",
    "Kurs 1. Juli bis 15 Uhr",
    "Meeting July 1 to 3 pm",
    "Meeting July 1 to 3:30 pm",
  ])("keeps the hour in %s an hour", (line) => {
    const read = readQuickEntry(line, options);
    expect(read).toMatchObject({ day: "2026-07-01", allDay: false });
    expect(read?.endDay).toBeUndefined();
    expect(read?.from).toBeGreaterThanOrEqual(900);
  });

  it("keeps a pair of numbers a time and not a span", () => {
    const plain = readQuickEntry("Shift from 9 to 5", options);
    expect(plain).toMatchObject({ title: "Shift", from: 540, to: 1020 });
    expect(plain?.day).toBeUndefined();
    const dentist = readQuickEntry("July 1 from 2 to 3 pm Dentist", options);
    expect(dentist).toMatchObject({ day: "2026-07-01", from: 840, to: 900 });
    expect(dentist?.endDay).toBeUndefined();
  });

  it("keeps the first day where an hour, or a day that does not exist, stands behind it", () => {
    const july = { today: "2026-07-10" };
    expect(readQuickEntry("Training 15. Juli – 9 bis 10 Uhr", july)).toMatchObject({ day: "2026-07-15" });
    expect(readQuickEntry("Training 15. Juli – 9 bis 10 Uhr", july)?.endDay).toBeUndefined();
    expect(readQuickEntry("Urlaub 1. Januar bis 30. Februar", options)?.endDay).toBeUndefined();
  });

  it("leaves a number of something in the title", () => {
    const read = readQuickEntry("Workshop 1. Juli – 12 Teilnehmer", options);
    expect(read).toMatchObject({ day: "2026-07-01" });
    expect(read?.endDay).toBeUndefined();
    expect(read?.title).toContain("12 Teilnehmer");
    expect(readQuickEntry("Holiday July 1 to 15 in Rome", options)).toMatchObject({
      day: "2026-07-01",
      endDay: "2026-07-15",
    });
    expect(readQuickEntry("Mi. 6. 1. Termin", { today: "2026-12-29" })?.day).not.toBe("2026-12-30");
  });

  it.each([
    ["Mi. 6.1. Zahnarzt 9 Uhr", "2027-01-06"],
    ["Fr. 8.1. Kino", "2027-01-08"],
    ["So. 10. Januar Brunch", "2027-01-10"],
  ])("takes the day written out in %s, not the weekday before it", (line, day) => {
    expect(readQuickEntry(line, { today: "2026-12-29" })?.day).toBe(day);
  });

  it("takes Fr. before a name for Frau, and before a time for Friday", () => {
    expect(readQuickEntry("Fr. Meier anrufen", options)?.day).toBeUndefined();
    expect(readQuickEntry("Fr. 9 Uhr Zahnarzt", options)).toMatchObject({
      title: "Zahnarzt",
      day: "2026-03-06",
    });
  });

  it.each([
    ["So früh wie möglich morgen", "So früh wie möglich", "2026-03-03"],
    ["Do taxes friday", "Do taxes", "2026-03-06"],
  ])("keeps a two-letter word without a dot out of %s", (line, title, day) => {
    expect(readQuickEntry(line, options)).toMatchObject({ title, day });
  });
});
