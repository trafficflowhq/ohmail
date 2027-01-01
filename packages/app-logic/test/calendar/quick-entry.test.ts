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

  it.each([
    ["Lunch Friday, 1pm", "Lunch", "2026-11-13", 780, 840],
    ["Treff Montag, 16 Uhr", "Treff", "2026-11-16", 960, 1020],
    ["Morgen, 10 Uhr Zahnarzt", "Zahnarzt", "2026-11-11", 600, 660],
    ["Kino am Montag, 20 Uhr", "Kino", "2026-11-16", 1200, 1260],
    ["Review on Monday, 3pm", "Review", "2026-11-16", 900, 960],
    ["Treff Mo, 16 Uhr", "Treff", "2026-11-16", 960, 1020],
    ["Montag, 16 Uhr, Treff", "Treff", "2026-11-16", 960, 1020],
    ["Friday 3pm, call Ben", "Call Ben", "2026-11-13", 900, 960],
    ["Sitzung 16 Uhr, Raum 3", "Sitzung Raum 3", undefined, 960, 1020],
    ["Sitzung 14-16 Uhr, Raum 3", "Sitzung Raum 3", undefined, 840, 960],
    ["Sitzung 14 - 16 Uhr, Raum 3", "Sitzung Raum 3", undefined, 840, 960],
    ["nächsten Montag, 9 Uhr Sitzung", "Sitzung", "2026-11-16", 540, 600],
    ["in 2 Wochen, 9 Uhr Kontrolle", "Kontrolle", "2026-11-24", 540, 600],
    ["Montag, 23. November, 10 Uhr Sitzung", "Sitzung", "2026-11-23", 600, 660],
    ["Montag 23. November 10 Uhr Sitzung", "Sitzung", "2026-11-23", 600, 660],
    ["Mo. 23. Nov. 10 Uhr Sitzung", "Sitzung", "2026-11-23", 600, 660],
    ["Sitzung Mo, 23.11., 10 Uhr", "Sitzung", "2026-11-23", 600, 660],
    ["Sitzung am Montag, den 23. November, 10 Uhr", "Sitzung", "2026-11-23", 600, 660],
    ["Sitzung am Montag, 23.11.2026, 10:30 Uhr", "Sitzung", "2026-11-23", 630, 690],
    ["Monday November 23 3pm Review", "Review", "2026-11-23", 900, 960],
    ["Review Monday, Nov 23, 2026, 3pm", "Review", "2026-11-23", 900, 960],
    ["Montag, 24. November, 10 Uhr Sitzung", "Montag, Sitzung", "2026-11-24", 600, 660],
    ["Zahnarzt 15 Uhr 30", "Zahnarzt", undefined, 930, 990],
    ["Zahnarzt 15 Uhr 30 morgen", "Zahnarzt", "2026-11-11", 930, 990],
    ["Zahnarzt 15 Uhr 30 morgen, Bern", "Zahnarzt Bern", "2026-11-11", 930, 990],
    ["Dienstag, 23.11. 2027, 10 Uhr Sitzung", "Sitzung", "2027-11-23", 600, 660],
    ["Sitzung von 14 Uhr 30 bis 16 Uhr 15", "Sitzung", undefined, 870, 975],
    ["Lunch with Ben, tomorrow, 1pm", "Lunch with Ben", "2026-11-11", 780, 840],
    ["Mo., 23. Nov., 10 Uhr Sitzung", "Sitzung", "2026-11-23", 600, 660],
    ["Mon., Nov 16, 3pm Review", "Review", "2026-11-16", 900, 960],
    ["next Friday, Nov 20, 3pm call", "Call", "2026-11-20", 900, 960],
    ["next Friday, Nov 13, 3pm call", "Next Friday, call", "2026-11-13", 900, 960],
    ["Morgen, 11. November, 9 Uhr Zahnarzt", "Zahnarzt", "2026-11-11", 540, 600],
    ["tomorrow Nov 11 3pm call", "Call", "2026-11-11", 900, 960],
    ["Heute, 23. November, 9 Uhr Sitzung", "Heute, Sitzung", "2026-11-23", 540, 600],
    ["Jeden Montag, 23. November, 9 Uhr Sitzung", "Jeden Montag, Sitzung", "2026-11-23", 540, 600],
    ["next Friday, 3pm call", "Call", "2026-11-20", 900, 960],
    ["Anruf heute, 18 Uhr", "Anruf", "2026-11-10", 1080, 1140],
  ])("reads a comma in %s", (line, title, day, from, to) => {
    const result = readQuickEntry(line, options);
    expect(result?.title).toBe(title);
    expect(result?.day).toBe(day);
    expect(result?.from).toBe(from);
    expect(result?.to).toBe(to);
  });

  it("reads a trailing comma in a guest, a place and a unit", () => {
    expect(readQuickEntry("Lunch with Ben, tomorrow, 1pm", options)?.guest).toBe("Ben");
    expect(readQuickEntry("Kino 20 Uhr 15 mit Anna", options)).toMatchObject({
      title: "Kino mit Anna",
      guest: "Anna",
      from: 1215,
      to: 1275,
    });
    expect(readQuickEntry("Treff 18 Uhr 30 in Bern", options)).toMatchObject({
      title: "Treff",
      from: 1110,
      to: 1170,
      place: "Bern",
    });
    expect(readQuickEntry("Treff 18 Uhr 30, Bern", options)).toMatchObject({
      title: "Treff Bern",
      from: 1110,
      to: 1170,
    });
    expect(readQuickEntry("Dinner at Nopi, friday 8pm", options)).toMatchObject({
      title: "Dinner",
      place: "Nopi",
      day: "2026-11-13",
      from: 1200,
      to: 1260,
    });
    expect(readQuickEntry("Anruf 15 Uhr Lissabon, Ben", options)).toMatchObject({
      title: "Anruf Ben",
      zone: "Europe/Lisbon",
      from: 900,
      to: 960,
    });
    expect(readQuickEntry("Ferien 20.11. bis 22.11., Zürich", options)).toMatchObject({
      title: "Ferien Zürich",
      day: "2026-11-20",
      endDay: "2026-11-22",
      allDay: true,
    });
    expect(readQuickEntry("Termin um 14 Uhr für 45 Minuten, Raum 3", options)).toMatchObject({
      title: "Termin Raum 3",
      from: 840,
      to: 885,
    });
  });

  it.each([
    ["Treffen mit Jan, 16 Uhr", "Treffen mit Jan", undefined, 960, 1020],
    ["Essen 12 Uhr 12 Personen", "Essen 12 Personen", undefined, 720, 780],
    ["Training 18 Uhr 45 Minuten", "Training 45 Minuten", undefined, 1080, 1140],
    ["Treff 18 Uhr 23 Nov", "Treff", "2026-11-23", 1080, 1140],
    ["Friday 1/2 day off", "1/2 day off", "2026-11-13", undefined, undefined],
    ["Kauf 2, 3 oder 4 Lampen morgen", "Kauf 2, 3 oder 4 Lampen", "2026-11-11", undefined, undefined],
  ])("keeps the present reading of %s", (line, title, day, from, to) => {
    const result = readQuickEntry(line, options);
    expect(result?.title).toBe(title);
    expect(result?.day).toBe(day);
    expect(result?.from).toBe(from);
    expect(result?.to).toBe(to);
  });

  it("reads only commas between ordinary words as nothing", () => {
    expect(readQuickEntry("Milch, Brot, Eier", options)).toBeNull();
  });

  it.each([
    ["Mittagessen 12 Uhr 30 am Freitag", { title: "Mittagessen", day: "2026-11-13", from: 750, to: 810 }],
    ["Essen 12 Uhr 30 am 20. November", { title: "Essen", day: "2026-11-20", from: 750, to: 810 }],
    ["Mittagessen 12:30 am Freitag", { title: "Mittagessen", day: "2026-11-13", from: 750, to: 810 }],
    ["Mittagessen 12:30 Uhr am Freitag", { title: "Mittagessen", day: "2026-11-13", from: 750, to: 810 }],
    ["Mittagessen 12 Uhr am Freitag", { title: "Mittagessen", day: "2026-11-13", from: 720, to: 780 }],
    ["Essen 12 am Freitag", { title: "Essen", day: "2026-11-13", from: 720, to: 780 }],
    ["Essen 12:30 am Freitag, Bern", { title: "Essen Bern", day: "2026-11-13", from: 750, to: 810 }],
    ["Treffen 9 Uhr 15 am Montag", { title: "Treffen", day: "2026-11-16", from: 555, to: 615 }],
    ["Treffen 15 Uhr 30 am Freitag", { title: "Treffen", day: "2026-11-13", from: 930, to: 990 }],
    ["Call 12:30 am", { title: "Call", day: undefined, from: 30, to: 90 }],
    ["Lunch 12:30 pm Friday", { title: "Lunch", day: "2026-11-13", from: 750, to: 810 }],
    ["12 am Friday", null],
    ["Call 12:30 am Friday", { title: "Call", day: "2026-11-13", from: 30, to: 90 }],
    [
      "Kapitel 10 bis 14 am Montag lesen",
      { title: "Kapitel 10 bis 14 lesen", day: "2026-11-16", from: undefined, to: undefined },
    ],
  ])("reads am in %s", (line, expected) => {
    const result = readQuickEntry(line, options);
    if (expected === null) expect(result).toBeNull();
    else
      expect({ title: result?.title, day: result?.day, from: result?.from, to: result?.to }).toEqual(
        expected,
      );
  });

  it("takes a weekday before a written range as one date", () => {
    const read = readQuickEntry("Fest Freitag 13. bis 15. November", options);
    expect(read).toMatchObject({
      title: "Fest",
      day: "2026-11-13",
      endDay: "2026-11-15",
      allDay: true,
    });
    expect(read?.from).toBeUndefined();
    expect(read?.to).toBeUndefined();
  });

  it.each([
    [
      "Review next Friday, on January 9 at 1pm",
      { title: "Review next Friday", day: "2027-01-09", from: 780, to: 840 },
    ],
    ["Probe Freitag, am 9. Januar um 13 Uhr", { day: "2027-01-09", from: 780, to: 840 }],
    ["Probe nächsten Freitag, den 9. Januar um 13 Uhr", { day: "2027-01-09", from: 780, to: 840 }],
    ["Taxi 10:30 to 5, High Street", { title: "Taxi to 5, High Street", from: 630, to: 690 }],
    [
      "Treffen 14 Uhr bis 20, Personen einweisen",
      { title: "Treffen bis 20, Personen einweisen", from: 840, to: 900 },
    ],
    ["Call 12:30 am 2027-11-23", { title: "Call", day: "2027-11-23", from: 30, to: 90 }],
  ])("preserves the reading of %s", (line, expected) => {
    expect(readQuickEntry(line, { ...options, today: "2027-01-01" })).toMatchObject(expected);
  });

  it.each([
    ["Review notes Friday, on January 9", { title: "Review notes Friday", day: "2027-01-09" }],
    ["Call at 12:30 am Freitag", { title: "Call", day: "2026-11-13", from: 30, to: 90 }],
    ["Call at 12:30 am 23 November", { title: "Call", day: "2026-11-23", from: 30, to: 90 }],
    ["Agenda: So, what now Friday", { title: "Agenda: So, what now", day: "2026-11-13" }],
    ["Check the Friday, after Easter", null],
    [
      "Teilnehmer abholen 15 Uhr 30, davon 4 aus Raum B",
      { title: "Teilnehmer abholen 30, davon 4 aus Raum B", from: 900, to: 960 },
    ],
    ["Treffen von 15 Uhr, bis 17 Uhr", { title: "Treffen", from: 900, to: 1020 }],
    [
      "Mittagessen 12:30 am nächsten Freitag, in Bern",
      { title: "Mittagessen", day: "2026-11-20", from: 750, to: 810, place: "Bern" },
    ],
    ["Treffen 15 Uhr 30 @Büro", { title: "Treffen", from: 930, to: 990, place: "Büro" }],
    ["Review Friday January 9 at 1pm", { title: "Review Friday", day: "2027-01-09", from: 780, to: 840 }],
  ])("reads %s with the rest of the line in view", (line, expected) => {
    const result = readQuickEntry(line, options);
    if (expected === null) expect(result).toBeNull();
    else expect(result).toMatchObject(expected);
  });

  it.each([
    "Lunch Friday, 1pm",
    "Treff Montag, 16 Uhr",
    "Morgen, 10 Uhr Zahnarzt",
    "Sitzung 14-16 Uhr, Raum 3",
    "Montag, 23. November, 10 Uhr Sitzung",
  ])("keeps the day and the hour of %s with or without its comma", (typed) => {
    const withComma = readQuickEntry(typed, options);
    const without = readQuickEntry(typed.replaceAll(",", ""), options);
    expect([withComma?.day, withComma?.endDay, withComma?.from, withComma?.to]).toEqual([
      without?.day,
      without?.endDay,
      without?.from,
      without?.to,
    ]);
  });
});
