/** @vitest-environment jsdom */
import { expect, it } from "vitest";
import { render } from "@testing-library/react";
import { EventCard } from "@ohmail/ui/calendar";
import { eventDetails, readCardDetails } from "../../src/calendar/event-card-details.js";
import type { CalendarEventFace } from "../../src/calendar/faces.js";
import { BodyText } from "@ohmail/letter-body";
import { linkedText } from "../../src/text/linked-text.js";
import { TextProvider, useText } from "../../src/text/index.js";
import en from "../../messages/calendar.en.json" with { type: "json" };
import de from "../../messages/calendar.de.json" with { type: "json" };

it.each(["notes", "second"])("makes the event's %s URL a real link", (field) => {
  const url = "https://example.test/meeting?room=blue&day=friday";
  const event = { title: "Meeting", tone: null, [field]: `Join ${url}. file:///tmp` } as CalendarEventFace;
  const details = readCardDetails(
    event,
    { when: "Today", rows: [], maps: undefined, invited: false, canEdit: true },
    Object.assign(() => "", { rich: () => "", has: () => false }),
  );
  const view = render(<EventCard {...details} close={{ label: "Close" }} />);
  try {
    expect(view.getByRole("link").getAttribute("href")).toBe(url);
  } finally {
    view.unmount();
  }
});

it.each(["calendar", "letter"])(
  "keeps balanced punctuation and apostrophes in %s destinations",
  (surface) => {
    const href = "https://example.test/O'Brien/Guide_(Europe)";
    const text = href + " (" + href + ").";
    const view = render(<div>{surface === "letter" ? <BodyText text={text} /> : linkedText(text)}</div>);
    try {
      expect(view.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual([href, href]);
    } finally {
      view.unmount();
    }
  },
);

it.each([
  ["en", en, "15 hours before"],
  ["de", de, "15 Stunden vorher"],
] as const)("reads imported whole-hour reminders in %s", (locale, messages, expected) => {
  function Reminder() {
    const record = { writes: [], invitees: [], alarms: [{ minutesBefore: 900 }] } as unknown as Parameters<
      typeof eventDetails
    >[0];
    return <span>{eventDetails(record, undefined, null, useText("calendar"), locale)[0]?.text}</span>;
  }
  const view = render(
    <TextProvider locale={locale} messages={messages} timeZone="Europe/Zurich">
      <Reminder />
    </TextProvider>,
  );
  try {
    expect(view.container.textContent).toBe(expected);
  } finally {
    view.unmount();
  }
});
