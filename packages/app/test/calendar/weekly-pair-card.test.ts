import { describe, expect, it } from "vitest";
import { createTranslator } from "use-intl/core";
import en from "../../messages/calendar.en.json";
import { eventDetails } from "../../src/calendar/event-card-details.js";
import type { Text } from "../../src/text/index.js";

describe("a series with two repeat rules shows both sentences", () => {
  const english = createTranslator({ locale: "en", namespace: "calendar", messages: en }) as Text;

  function card(repeat: unknown) {
    const record = {
      writes: [],
      invitees: [],
      alarms: [],
      organizer: null,
      start: { kind: "date", value: "20261116" },
      repeat,
    } as unknown as Parameters<typeof eventDetails>[0];
    return eventDetails(record, undefined, null, english, "en");
  }

  it("joins two rule sentences into one repeat row", () => {
    const rows = card({ rules: ["FREQ=WEEKLY;BYDAY=MO", "FREQ=WEEKLY;BYDAY=WE"], excluded: [], added: [] });
    const repeatRows = rows.filter((row) => row.label === english("edit.repeatLabel"));
    expect(repeatRows).toHaveLength(1);
    expect(repeatRows[0]!.children).toBe("Every week on Monday and Every week on Wednesday");
  });

  it("says the sentence once when the same rule is stored twice", () => {
    const rows = card({ rules: ["FREQ=WEEKLY;BYDAY=MO", "FREQ=WEEKLY;BYDAY=MO"], excluded: [], added: [] });
    const control = card({ rules: ["FREQ=WEEKLY;BYDAY=MO"], excluded: [], added: [] });
    const repeatRows = rows.filter((row) => row.label === english("edit.repeatLabel"));
    expect(repeatRows).toHaveLength(1);
    expect(repeatRows[0]!.children).toBe(control[0]!.children);
  });
});
