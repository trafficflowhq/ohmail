/** @vitest-environment jsdom */
import { expect, it } from "vitest";
import { render } from "@testing-library/react";
import { eventDetails } from "../../src/calendar/event-card-details.js";
import { TextProvider, useText } from "../../src/text/index.js";
import en from "../../messages/calendar.en.json" with { type: "json" };

function alarm(minutesBefore: number, method: string) {
  return { minutesBefore, method };
}

function Reminder({ alarms }: { alarms: { minutesBefore: number; method: string }[] }) {
  const record = { writes: [], invitees: [], alarms } as unknown as Parameters<typeof eventDetails>[0];
  return <span>{eventDetails(record, undefined, null, useText("calendar"), "en")[0]?.text}</span>;
}

function readCard(alarms: { minutesBefore: number; method: string }[]) {
  const view = render(
    <TextProvider locale="en" messages={en} timeZone="Europe/Zurich">
      <Reminder alarms={alarms} />
    </TextProvider>,
  );
  return view;
}

it("names a lead time once when two methods share it", () => {
  const alarms = [alarm(15, "notice"), alarm(15, "mail")];
  const snapshot = JSON.stringify(alarms);
  const view = readCard(alarms);
  try {
    expect(view.container.textContent).toBe("15 minutes before");
    expect(JSON.stringify(alarms)).toBe(snapshot);
    expect(alarms).toHaveLength(2);
  } finally {
    view.unmount();
  }
});

it("still lists different lead times together", () => {
  const view = readCard([alarm(15, "mail"), alarm(30, "notice")]);
  try {
    expect(view.container.textContent).toBe("15 minutes before and 30 minutes before");
  } finally {
    view.unmount();
  }
});

it("keeps the zero lead time", () => {
  const view = readCard([alarm(0, "notice"), alarm(0, "mail")]);
  try {
    expect(view.container.textContent).toBe("At the time");
  } finally {
    view.unmount();
  }
});
