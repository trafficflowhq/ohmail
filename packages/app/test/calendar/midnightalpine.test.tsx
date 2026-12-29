/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dayOfIso } from "@ohmail/app-logic/calendar";
import type { CalendarEventFace } from "../../src/calendar/faces.js";
import { useEventCardRows } from "../../src/calendar/event-card-rows.js";
import type { HostContract } from "../../src/host/index.js";
import { TextProvider, useText, type Messages } from "../../src/text/index.js";
import calendarEn from "../../messages/calendar.en.json" with { type: "json" };

vi.mock("@ohmail/app-logic/reader", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ohmail/app-logic/reader")>();
  return { ...actual, readerZone: () => "Europe/Zurich" };
});

const WORDS_EN = calendarEn as unknown as Messages;

const record = {
  id: "a",
  writes: [],
  invitees: [],
  start: { kind: "date", value: "20260105" },
  alarms: [{ method: "notice", minutesBefore: 1440 }],
};

const host = {
  wires: { calendar: { events: () => [{ record }] } },
  engine: { store: { entries: () => [], get: () => undefined } },
} as unknown as HostContract;

function draw(day: string) {
  const event = { id: "a", recordId: "a", start: dayOfIso(day)! } as unknown as CalendarEventFace;
  function Card() {
    const t = useText("calendar");
    const rows = useEventCardRows(event, host, t, []);
    return <span>{rows.at(-1)?.text}</span>;
  }
  render(
    <TextProvider locale="en" timeZone="Europe/Zurich" messages={WORDS_EN}>
      <Card />
    </TextProvider>,
  );
}

afterEach(cleanup);

describe("the reminder hour on an all-day meeting across a clock change", () => {
  it.each([
    ["2026-03-30", "2 days before at 23:00"],
    ["2026-10-26", "The day before at 01:00"],
  ])("says the real hour for the day before %s", (day, expected) => {
    draw(day);
    expect(screen.getByText(expected)).toBeDefined();
  });

  it("keeps midnight where the clocks did not change", () => {
    draw("2026-04-06");
    expect(screen.getByText("The day before at 00:00")).toBeDefined();
  });
});
