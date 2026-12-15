// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { Slot } from "@ohmail/ui/base";
import { TimeGrid } from "@ohmail/ui/calendar";
import { MessageHead, Switcher } from "@ohmail/ui/mail";

import { MonthView } from "../src/month/index.js";
import { actLog, NO_EDGE, rangeInput, Words } from "./support/range-world.js";

afterEach(cleanup);

for (const locale of ["en", "de"] as const) {
  const german = locale === "de";
  const calendar = german ? "Kalender" : "Calendar";

  for (const current of ["mail", "cal"] as const) {
    it(`names the ${locale} pair destination from ${current} by its wordmark`, () => {
      render(
        <Switcher
          kind="pair"
          current={current}
          label={calendar}
          mail={{ word: "ohmail", label: "Mail" }}
          cal={{ word: "ohcal", label: calendar }}
        />,
      );
      const name = current === "mail" ? `ohcal · ${calendar}` : "ohmail · Mail";
      expect(screen.getByRole("button", { name })).toBeTruthy();
    });
  }
  it(`names the ${locale} details disclosure by its visible word and purpose`, () => {
    const label = german ? "Details" : "details";
    const name = german ? "Das genaue Datum anzeigen" : "Show the exact date";
    render(
      <MessageHead
        sender={{ name: "Alex", address: "" }}
        menu={{ label: "Menu" }}
        stamp={{ when: "Today", full: false, title: "Date" }}
        to={[{ word: "to", people: [{ name: "Alex" }] }]}
        details={{ label, name, open: false, lines: [] }}
      />,
    );
    expect(screen.getByRole("button", { name: `${label} · ${name}` })).toBeTruthy();
  });
}
it.each([
  ["No end date", "Pick a date"],
  ["Kein Enddatum", "Datum wählen"],
  ["At most once a day", "How often per person"],
  ["Höchstens einmal am Tag", "Wie oft pro Person"],
  ["All", "Show rules that file into"],
  ["Alle", "Regeln zeigen, die einsortieren in"],
  ["Studio", "Mailbox"],
  ["Studio", "Postfach"],
  ["Workshop", "New events go to"],
  ["Workshop", "Neue Termine kommen in"],
  ["06:00", "From"],
  ["06:00", "Von"],
  ["22:00", "To"],
  ["22:00", "Bis"],
  ["None", "Second time zone"],
  ["Keine", "Zweite Zeitzone"],
])("names the choice %s with its purpose %s", (value, label) => {
  render(
    <Slot nameValue label={label}>
      {value}
    </Slot>,
  );
  expect(screen.getByRole("button", { name: `${value} · ${label}` })).toBeTruthy();
});

it.each([
  ["Mon", "Monday, December 7, 2026", "December 2026"],
  ["Mo", "Montag, 7. Dezember 2026", "Dezember 2026"],
])("includes the visible weekday %s and date", (weekday, label, monthAndYear) => {
  render(
    <TimeGrid
      days={[{ id: "day", weekday, date: "7", label, monthAndYear }]}
      firstHour={7}
      hourHeight={60}
      hourLabels={["07:00"]}
    />,
  );
  expect(screen.getByRole("button", { name: `${weekday} 7 ${monthAndYear}` })).toBeTruthy();
});
it.each([
  ["en", "1 Dec", "Tue 1 Dec"],
  ["de", "1. Dez.", "Di., 1. Dez."],
] as const)("includes the %s month boundary %s", (lang, number, label) => {
  render(
    <Words lang={lang}>
      <MonthView input={rangeInput()} acts={actLog().acts} edge={NO_EDGE} />
    </Words>,
  );
  expect(screen.getByRole("button", { name: label }).textContent).toContain(number);
});
