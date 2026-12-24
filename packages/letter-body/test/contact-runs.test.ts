import { expect, it } from "vitest";
import { contactRuns } from "../src/contact-runs.js";

const found = (text: string) => contactRuns(text).map(({ kind, text, href }) => [kind, text, href]);
const words = (text: string) => contactRuns(text).map((run) => run.text);

it("finds what can be called and where somebody lives, in the sender's own words", () => {
  expect(found("I live at Zypressenstrasse 85, 8004 Zürich, 3rd floor. Phone 044 555 12 12, or +41 (0)79 555 12 13.")).toEqual([
    [
      "place",
      "Zypressenstrasse 85, 8004 Zürich",
      "https://www.openstreetmap.org/search?query=Zypressenstrasse+85%2C+8004+Z%C3%BCrich",
    ],
    ["phone", "044 555 12 12", "tel:0445551212"],
    ["phone", "+41 (0)79 555 12 13", "tel:+41795551213"],
  ]);
  expect(words("Bahnhofplatz 3\n70173 Stuttgart\nTel.: 0711/5550199\nMobil +49 171 5550188")).toEqual([
    "Bahnhofplatz 3\n70173 Stuttgart",
    "0711/5550199",
    "+49 171 5550188",
  ]);
  expect(words("12 rue de la Gare, 75002 Paris. Call (555) 010-0199.")).toEqual([
    "12 rue de la Gare, 75002 Paris",
    "(555) 010-0199",
  ]);
});

it("leaves what is not understood whole, and what only looks like one, alone", () => {
  for (const text of [
    "+41 79 555 12 13 14 15 16 17",
    "Phone 044 555 12 12 13 14 15",
    "Phone 044 555 12 12 / 13 and Tel. 044 555 12 12-abc",
    "Phone 044 555 12 12 +41 79 555 12 13",
    "Freitag 18, 2026 Winterfest and Seite 12, 2026 Dezember",
    "Wir treffen uns am Festplatz 1, 2026 Winterfest",
    "Order number 044 555 12 12, customer 0800 123 456, item 555-010-0199",
    "01.12.2026, 09:30 to 03.01.2027",
    "Order 0012345678 and invoice 2026-004711",
    "IBAN CH93 0076 2011 6238 5295 7 or DE89 3704 0044 0532 0130 00",
    "CHF 1 200.50, 0.05 percent, 10 000 000 people",
  ])
    expect(found(text), text).toEqual([]);
});

it("calls no sum, measure, version or day that is written with a plus", () => {
  for (const text of [
    "+15.000.000 EUR",
    "+15.000.000",
    "+15.000.000.000 in all",
    "+15 000 000 000 over last year",
    "+41 500 000 000 CHF, USD +12025550100, a rise of +41 44 555 01 00 %",
    "+41.500.000.000",
    "+2,5 % and +1.000 Stück, +150 000 000 Stück",
    "+25 °C, +25.5 °C, +100000000 m",
    "version +1.2.3-4567 and build +2026.12.23.1",
    "+01.12.2026 - 03.01.2027",
    "+41 44 555 01 00 m, +41 44 555 01 00 kg",
    "+28 555 010 01 22 and +999 555 010 01 22 and +999 555 010 01 22 33 44 55",
    "2 +41 44 555 01 00 and x=+41445550100",
  ])
    expect(found(text), text).toEqual([]);
});

it("still calls the numbers people write", () => {
  for (const [text, href] of [
    ["+41 44 555 01 00", "tel:+41445550100"],
    ["+41 (0)44 555 01 00", "tel:+41445550100"],
    ["+41 (44) 555 01 00", "tel:+41445550100"],
    ["+41445550100", "tel:+41445550100"],
    ["+41 44/555 01 00", "tel:+41445550100"],
    ["+41.44.555.01.00", "tel:+41445550100"],
    ["+49 (0)30 5550 1234", "tel:+493055501234"],
    ["+49 30/55501234", "tel:+493055501234"],
    ["+49171 5550188", "tel:+491715550188"],
    ["+49 171-5550188", "tel:+491715550188"],
    ["+420 555 010 199", "tel:+420555010199"],
    ["+34 655 501 019", "tel:+34655501019"],
    ["+1 202-555-0199", "tel:+12025550199"],
  ] as const)
    for (const sentence of [text, `Call me: ${text}.`, `(${text}), or write`, `${text}\nKind regards`])
      expect(found(sentence), sentence).toEqual([["phone", text, href]]);
  for (const signature of [
    "T +41 44 555 01 00 M +41 79 555 01 13 F +41 44 555 01 09",
    "Tel:+41 44 555 01 00 | Mobil:+41 79 555 01 13 | Fax: +41 44 555 01 09",
    "Vincent +41 44 555 01 00 – Mo bis Fr, +41 79 555 01 13 / +41 44 555 01 09",
  ])
    expect(words(signature), signature).toEqual(["+41 44 555 01 00", "+41 79 555 01 13", "+41 44 555 01 09"]);
  expect(words("Tel. 044 555 01 00, Telefon: 030/5550123, Phone (030) 555 0123, Mobil 0171-5550188")).toEqual([
    "044 555 01 00",
    "030/5550123",
    "(030) 555 0123",
    "0171-5550188",
  ]);
});

/** What reading `line` costs the processor, the best of five: a busy machine's waiting is not in it. */
function work(line: string): number {
  const costs = Array.from({ length: 5 }, () => {
    const from = process.cpuUsage();
    contactRuns(line);
    return process.cpuUsage(from).user;
  });
  return Math.min(...costs);
}

it("reads a hostile line about as fast as a harmless one of its length", () => {
  const long = (shape: string) => `Weg 12, ${shape.repeat(50_000 / shape.length)}x`;
  const harmless = Math.max(work(long("Room 12 is free, ")), 100);
  const shapes = ["A'", "A-", "(1", "(1 ", "1 (", "1    ", "+1 ", "8004 A", "Weg 1, 8004 A", "Phone 044 ", "1 rue ", "12 rue a b c d ", "+41 44 555 01 00 "];
  for (const shape of shapes) expect(work(long(shape)) / harmless, JSON.stringify(shape)).toBeLessThan(100);
});

it("takes a letter's spaces as spaces and keeps the sender's own characters", () => {
  for (const space of ["\u00A0", "\u202F", "\u2009", "\u2007"]) {
    expect(found(`+49 30 5550 1234${space}56`), space).toEqual([
      ["phone", `+49 30 5550 1234${space}56`, "tel:+49305550123456"],
    ]);
    expect(found(`+41${space}44 555${space}01 00`), space).toEqual([
      ["phone", `+41${space}44 555${space}01 00`, "tel:+41445550100"],
    ]);
    expect(found(`+41 500 000 000${space}CHF`), space).toEqual([]);
    expect(found(`CHF${space}+41 500 000 000`), space).toEqual([]);
  }
});

it("reads a number written with ordinary spaces as before", () => {
  expect(found("+49 30 5550 1234 56")).toEqual([["phone", "+49 30 5550 1234 56", "tel:+49305550123456"]]);
  expect(found("+41 44 555 01 00")).toEqual([["phone", "+41 44 555 01 00", "tel:+41445550100"]]);
  expect(found("+41 500 000 000 CHF")).toEqual([]);
  expect(found("CHF +41 500 000 000")).toEqual([]);
});

it("takes the further spaces and the joined hyphen as one of their own", () => {
  for (const between of ["\u2002", "\u2003", "\u2004", "\u2005", "\u2006", "\u2008", "\u200A", "\u205F", "\u3000", "\u2011"]) {
    expect(found(`+49 30 5550 1234${between}56`), between).toEqual([
      ["phone", `+49 30 5550 1234${between}56`, "tel:+49305550123456"],
    ]);
    expect(found(`+41 500 000 000${between}CHF`), between).toEqual([]);
  }
});

it("lets no character nobody sees cut a number", () => {
  for (const hidden of ["\u00AD", "\u200B", "\u200C", "\u200D", "\u2060", "\uFEFF"]) {
    expect(found(`+49 30 5550 1234${hidden}56`), hidden).toEqual([]);
    expect(found(`+41 500 000 000${hidden}CHF`), hidden).toEqual([]);
  }
});

it("takes a tab as the space between two groups of a number", () => {
  for (const space of ["\t", "\u2009", "\u00A0"]) {
    expect(found(`+49 30 5550 1234${space}56`), space).toEqual([
      ["phone", `+49 30 5550 1234${space}56`, "tel:+49305550123456"],
    ]);
    expect(found(`+41${space}44 555${space}01 00`), space).toEqual([
      ["phone", `+41${space}44 555${space}01 00`, "tel:+41445550100"],
    ]);
  }
});

it("calls no sum a currency marks before or behind it, past any white space", () => {
  for (const text of [
    "+41 500 000 000\tCHF",
    "+41 500 000 000\tSEK",
    `+41 500 000 000${" ".repeat(30)}CHF`,
    "CAD +49 30 5550 123456",
    "SEK +49 30 5550 123456",
    "+49 30 5550 123456 SEK",
    "+49 30 5550 123456\tCAD",
    "€ +49 30 5550 123456",
    "+49 30 5550 123456 €",
  ])
    expect(found(text), text).toEqual([]);
});

it("reads a capital TEL, FAX or MOB before a number as its label, not a currency", () => {
  expect(found("TEL +41 44 555 01 00")).toEqual([["phone", "+41 44 555 01 00", "tel:+41445550100"]]);
  expect(found("MOB +49 171 5550188")).toEqual([["phone", "+49 171 5550188", "tel:+491715550188"]]);
});

it("judges a number with the words beside its piece of a formatted letter, and links into none of them", () => {
  const shape = (text: string, before = "", after = "") =>
    contactRuns(text, before, after).map(({ kind, text, href }) => [kind, text, href]);
  const whole = [["phone", "+49 30 5550 123456", "tel:+49305550123456"]];
  // It goes on, or began, in the piece beside it: cut, and no link.
  for (const [before, text, after] of [
    ["", "+49 30 5550 1234", "56"],
    ["", "+49 30 5550 1234 ", "56 78"],
    ["+49 ", "30 5550 123456", ""],
    ["+49 30 ", "+49 30 5550 123456", ""],
    ["", "+41 500 000 000 ", "CHF"],
    ["", "+41 500 000 000", " SEK"],
    ["CAD", " +49 30 5550 123456", ""],
    ["", "+49 30 5550 123456", "/57"],
  ] as const) expect(shape(text, before, after), `${before}|${text}|${after}`).toEqual([]);
  // A plain word beside it is no hindrance, and a label in the piece before counts as one.
  expect(shape(" +49 30 5550 123456", "Phone")).toEqual(whole);
  expect(shape("+49 30 5550 123456", "Phone: ")).toEqual(whole);
  expect(shape("+49 30 5550 123456 ", "", "the office")).toEqual(whole);
  expect(shape("+49 30 5550 123456", "\n", "\n")).toEqual(whole);
  expect(shape("044 555 12 12", "Tel. ")).toEqual([["phone", "044 555 12 12", "tel:0445551212"]]);
  // An address that touches a word may be cut there, and stays text.
  expect(shape("I live at Zypressenstrasse 85, 8004 Zürich", "", "berg")).toEqual([]);
  expect(shape("I live at Zypressenstrasse 85, 8004 Zürich", "at").map(([kind]) => kind)).toEqual(["place"]);
});
