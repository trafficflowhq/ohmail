import { expect, it } from "vitest";
import { eventRowLabel } from "../../src/calendar/row-stop.js";

const words = ((key: string) => key) as Parameters<typeof eventRowLabel>[2];

function workshop() {
  return {
    title: "Workshop",
    second: "Cancelled by organizer",
    people: ["Team"],
    state: "off",
    waits: true,
    letter: { id: "l", cancelled: true, text: "Cancelled by organizer" },
    status: { text: "Not saved", failed: true, mark: "warn" },
  } as unknown as Parameters<typeof eventRowLabel>[0];
}

it("names the failed save beside a cancelled workshop with a letter", () => {
  expect(eventRowLabel(workshop(), "09:00", words, false)).toBe(
    "Workshop · 09:00 · Cancelled by organizer · Team · Not saved",
  );
});

it("keeps the listed row without a name because the description carries the status", () => {
  expect(eventRowLabel(workshop(), "09:00", words, true)).toBeUndefined();
});
