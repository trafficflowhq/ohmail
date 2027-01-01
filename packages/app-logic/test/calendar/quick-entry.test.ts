import { describe, expect, it } from "vitest";
import { readQuickEntry } from "../../src/calendar/quick-entry.js";

const today = "2026-11-10";
const options = {
  today,
  zoneOf: (word: string) =>
    ["lisbon", "lissabon"].includes(word.toLowerCase()) ? "Europe/Lisbon" : undefined,
};

describe("typing a new calendar event", () => {
  it.each([
    [
      "lunch with Ben tomorrow 1pm",
      { title: "Lunch with Ben", day: "2026-11-11", from: 780, to: 840, guest: "Ben" },
    ],
    [
      "Mittagessen mit Ben morgen 13 Uhr",
      { title: "Mittagessen mit Ben", day: "2026-11-11", from: 780, to: 840, guest: "Ben" },
    ],
    ["dentist thu 9:30 for 75 min", { title: "Dentist", day: "2026-11-12", from: 570, to: 645 }],
    ["Zahnarzt Do 9.30", { title: "Zahnarzt", day: "2026-11-12", from: 570 }],
    ["Zahnarzt Do. 9.30", { title: "Zahnarzt", day: "2026-11-12", from: 570 }],
    ["So früh wie möglich morgen", { title: "So früh wie möglich", day: "2026-11-11" }],
    ["Do taxes friday", { title: "Do taxes", day: "2026-11-13" }],
    ["Zahnarzt Do 9.30 für 75 Min", { title: "Zahnarzt", day: "2026-11-12", from: 570, to: 645 }],
    [
      "Makersfest 20 nov to 22 nov in Zürich",
      { title: "Makersfest", day: "2026-11-20", endDay: "2026-11-22", allDay: true, place: "Zürich" },
    ],
    [
      "Makersfest 20.–22. Nov in Zürich",
      { title: "Makersfest", day: "2026-11-20", endDay: "2026-11-22", allDay: true, place: "Zürich" },
    ],
    [
      "run with Reto every thursday 7am",
      { title: "Run with Reto every thursday", day: "2026-11-12", from: 420, to: 480, guest: "Reto" },
    ],
    [
      "Laufen mit Reto jeden Donnerstag 7 Uhr",
      { title: "Laufen mit Reto jeden Donnerstag", day: "2026-11-12", from: 420, to: 480, guest: "Reto" },
    ],
    ["call Inês 3pm Lisbon", { title: "Call Inês", from: 900, to: 960, zone: "Europe/Lisbon" }],
    ["Anruf Inês 15 Uhr Lissabon", { title: "Anruf Inês", from: 900, to: 960, zone: "Europe/Lisbon" }],
    ["review in 2 weeks 10am", { title: "Review", day: "2026-11-24", from: 600, to: 660 }],
    ["Review in 2 Wochen 10 Uhr", { title: "Review", day: "2026-11-24", from: 600, to: 660 }],
    ["glaze test next friday 2-4pm", { title: "Glaze test", day: "2026-11-20", from: 840, to: 960 }],
    ["Glasurtest nächsten Freitag 14–16 Uhr", { title: "Glasurtest", day: "2026-11-20", from: 840, to: 960 }],
    [
      "Lea's birthday 26 nov every year",
      { title: "Lea's birthday every year", day: "2026-11-26", allDay: true },
    ],
    [
      "Leas Geburtstag 26. Nov jedes Jahr",
      { title: "Leas Geburtstag jedes Jahr", day: "2026-11-26", allDay: true },
    ],
    ["team lunch noon", { title: "Team lunch", from: 720, to: 780 }],
    ["Teamessen mittags", { title: "Teamessen", from: 720, to: 780 }],
    ["pizza friday after work", { title: "Pizza after work", day: "2026-11-13", allDay: true }],
    ["Pizza Freitag nach der Arbeit", { title: "Pizza nach der Arbeit", day: "2026-11-13", allDay: true }],
    ["flight at 6", { title: "Flight", from: 360, to: 420 }],
    ["Flug um 6", { title: "Flug", from: 360, to: 420 }],
    [
      "Meet tomorrow at 22:50 @ Upper hall alert 15 min",
      { title: "Meet", day: "2026-11-11", from: 1370, to: 1430, place: "Upper hall", alert: 15 },
    ],
    ["meet 12/11", { title: "Meet", day: "2026-11-12", allDay: true }],
    ["Meeting at 9-5", { title: "Meeting", from: 540, to: 1020 }],
    ["Class at 10-3", { title: "Class", from: 600, to: 900 }],
    ["Lunch 12:30-1:30", { title: "Lunch", from: 750, to: 810 }],
    ["Review 11am-1", { title: "Review", from: 660, to: 780 }],
    ["Call 2pm-4", { title: "Call", from: 840, to: 960 }],
    ["Party 10pm-12", { title: "Party", from: 1320, to: 1440 }],
    ["Night shift at 22-6", { title: "Night shift", from: 1320, to: 1800 }],
    ["Night shift 10pm-6am", { title: "Night shift", from: 1320, to: 1800 }],
    ["Meeting from 9 to 5", { title: "Meeting", from: 540, to: 1020 }],
    ["Meeting 9am to 5pm", { title: "Meeting", from: 540, to: 1020 }],
    ["Meeting 9 am to 5 pm", { title: "Meeting", from: 540, to: 1020 }],
    ["Treff von 9 bis 17 Uhr", { title: "Treff", from: 540, to: 1020 }],
    ["Treff 14 bis 16 Uhr", { title: "Treff", from: 840, to: 960 }],
    ["Treff 14:00 bis 15:30", { title: "Treff", from: 840, to: 930 }],
    ["Nachtschicht von 22 bis 6 Uhr", { title: "Nachtschicht", from: 1320, to: 1800 }],
    ["Kurs Mo 9 bis 10 Uhr", { title: "Kurs", day: "2026-11-16", from: 540, to: 600 }],
    ["Call friday from 2 to 3pm", { title: "Call", day: "2026-11-13", from: 840, to: 900 }],
    ["Party 10 pm to 2 am", { title: "Party", from: 1320, to: 1560 }],
    ["Conference 9 am to 11 pm", { title: "Conference", from: 540, to: 1380 }],
    ["Call 9:00 - 10:30", { title: "Call", from: 540, to: 630 }],
    ["Messe 9 - 17 Uhr", { title: "Messe", from: 540, to: 1020 }],
    // A leading nought is the 24-hour clock.
    ["Festival 11:00-00:00", { title: "Festival", from: 660, to: 1440 }],
    ["Flug 10:45 bis 05:30", { title: "Flug", from: 645, to: 1770 }],
    // The German "am" belongs to the day or the place.
    ["Kurs 9-12 am Montag", { title: "Kurs", day: "2026-11-16", from: 540, to: 720 }],
    ["Kurs 9:00 bis 12:30 am Freitag", { title: "Kurs", day: "2026-11-13", from: 540, to: 750 }],
    ["Picknick von 11 bis 12 am See", { title: "Picknick am See", from: 660, to: 720 }],
    // A number of things, a house or a room is no end and no start.
    ["Pitch 10am to 4 investors", { title: "Pitch to 4 investors", from: 600, to: 660 }],
    ["Taxi 10:30 to 5 High Street", { title: "Taxi to 5 High Street", from: 630, to: 690 }],
    ["Raum 12 - 14:00 Besprechung", { title: "Raum 12 - Besprechung", from: 840, to: 900 }],
    ["Abgabe Übung 3 bis 12 Uhr", { title: "Abgabe Übung 3 bis", from: 720, to: 780 }],
    ["Raum 14 - 9 Uhr", { title: "Raum 14 -", from: 540, to: 600 }],
    ["9am - 3 interviews", { title: "- 3 interviews", from: 540, to: 600 }],
    ["Call 14:00 - 01 23 45 67 89", { title: "Call - 01 23 45 67 89", from: 840, to: 900 }],
    ["Nachtschicht 22 - 6 Uhr", { title: "Nachtschicht", from: 1320, to: 1800 }],
    ["Kurs 9 - 12 am Montag", { title: "Kurs", day: "2026-11-16", from: 540, to: 720 }],
    ["Meeting 2pm to 4 tomorrow", { title: "Meeting", day: "2026-11-11", from: 840, to: 960 }],
    ["Hotel 3pm to 12 nov, Basel", { title: "Hotel to Basel", day: "2026-11-12", from: 900, to: 960 }],
  ] as const)("reads %s", (line, expected) => {
    expect(readQuickEntry(line, options)).toMatchObject(expected);
  });

  it.each([
    "Do homework",
    "Call in the morning",
    "Morgens im Büro halb zwei",
    "Meeting the Friday after",
    "First Monday of the month",
    "plan 9 to 5",
    "plan 9-5",
  ])("leaves unrecognized timing words in %s", (line) => {
    const result = readQuickEntry(line, options);
    expect(result?.day).toBeUndefined();
    expect(result?.from).toBeUndefined();
    expect(result?.title ?? line).toContain(line.includes("Büro") ? "halb zwei" : line);
  });

  it("marks exactly the parts of the line that fill fields", () => {
    const line = "Dentist thu 9:30 for 75 min";
    const result = readQuickEntry(line, options);
    expect(result?.marks.map(([from, to]) => line.slice(from, to))).toEqual(["thu", "9:30", "for 75 min"]);
  });
});
