/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { calendarRecord, connectionRecord, mirror, mountFrame, NONE } from "../calsetup/world.js";

afterEach(cleanup);

const cancelledOne = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "BEGIN:VEVENT",
  "UID:gone@example.test",
  "SUMMARY:Kiln check",
  "DTSTART:20261208T140000Z",
  "DTEND:20261208T150000Z",
  "STATUS:CANCELLED",
  "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

function world() {
  const w = mirror();
  w.put("calendar_connection", "conn-1", connectionRecord());
  w.put("calendar", "cal-1", calendarRecord());
  return w;
}

it.each([
  ["cancelled", cancelledOne, "Choose an event"],
  ["standing", cancelledOne.replace("STATUS:CANCELLED\r\n", ""), "New event"],
] as const)("opens a file of one %s meeting with the dialog that fits it", async (kind, file, name) => {
  mountFrame("#/cal/week/2026-12-08", world(), NONE);
  window.dispatchEvent(new CustomEvent("ohmail:calendar-file", { detail: file }));
  const dialog = await screen.findByRole("dialog", { name });
  if (kind === "standing") return expect(dialog.textContent).not.toMatch(/cancelled/i);
  expect(dialog.textContent).toMatch(/cancelled/i);
  // It can still be taken over, on purpose.
  fireEvent.click(screen.getByRole("button", { name: /Kiln check/ }));
  await screen.findByRole("dialog", { name: "New event" });
});
