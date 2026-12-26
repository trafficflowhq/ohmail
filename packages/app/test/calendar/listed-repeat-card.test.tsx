/** @vitest-environment jsdom */
import { expect, it } from "vitest";
import { render } from "@testing-library/react";
import { eventDetails } from "../../src/calendar/event-card-details.js";
import { TextProvider, useText } from "../../src/text/index.js";
import en from "../../messages/calendar.en.json" with { type: "json" };

function card(repeat: unknown) {
  function Listing() {
    const record = {
      writes: [],
      invitees: [],
      alarms: [],
      organizer: null,
      start: { kind: "date", value: "20261116" },
      repeat,
    } as unknown as Parameters<typeof eventDetails>[0];
    const rows = eventDetails(record, undefined, null, useText("calendar"), "en");
    return (
      <span>
        {rows.map((row, index) => (
          <span key={index}>
            <b>{row.label}</b>
            <span>{row.text ?? row.children}</span>
          </span>
        ))}
      </span>
    );
  }
  return render(
    <TextProvider locale="en" messages={en} timeZone="Europe/Zurich">
      <Listing />
    </TextProvider>,
  );
}

it("tells the reader when a series lists its dates one by one", () => {
  const view = card({ rules: [], excluded: [], added: [{ kind: "date", value: "20261118" }] });
  try {
    const labels = view.getAllByText("Repeat");
    expect(labels).toHaveLength(1);
    expect(labels[0]!.parentElement?.textContent).toBe("RepeatIts dates are set one by one.");
  } finally {
    view.unmount();
  }
});

it("says nothing about repeat when the record has none", () => {
  const view = card(null);
  try {
    expect(view.queryAllByText("Repeat")).toHaveLength(0);
    expect(view.queryByText("Its dates are set one by one.")).toBeNull();
  } finally {
    view.unmount();
  }
});
