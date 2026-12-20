/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { CalendarEventRecord } from "@ohmail/wire";
import month from "../packages/app/messages/month.en.json" with { type: "json" };
import { hostedSeriesOf, hostedSeriesSource } from "../packages/services/src/calendar/hosted-series.js";
import { calendarRecord, connectionRecord, mirror, mountFrame, NONE, UPDATED } from "../packages/app/test/calsetup/world.js";

afterEach(cleanup);

const at = String(Date.UTC(2027, 0, 28));

async function familyMenu(access: "writer" | "reader") {
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
  const world = mirror();
  world.put("calendar_connection", "conn-1", connectionRecord());
  world.put("calendar", "cal-1", calendarRecord({ name: "Family", access }));
  const event: CalendarEventRecord = {
    id: "birthday", calendarId: "cal-1", uid: "birthday", title: "Robin’s birthday",
    recurrenceId: "", thisAndFuture: false, sequence: 0, status: "confirmed",
    notes: null, place: null, callLink: null, duration: null,
    start: { kind: "date", value: "20240128" }, end: { kind: "date", value: "20240129" },
    startsAt: new Date(Date.UTC(2024, 0, 28)).toISOString(), endsAt: null, occurrenceAt: null,
    repeat: { rules: ["FREQ=YEARLY"], added: [], excluded: [] },
    busy: true, private: false, organizer: null, myAnswer: null, heldBack: false,
    invitees: [], alarms: [], cut: false, writes: [], updatedAt: UPDATED,
  };
  const source = hostedSeriesSource({
    ...event,
    deleteScopes: ["record", "occurrence", "following"],
    deleteMembers: [{ at: null, range: false, organizer: null, guests: [] }],
  });
  const copy = hostedSeriesOf(source, null);
  world.put("calendar_event", event.id, { ...event, deleteScopes: copy?.deleteScopes, deleteMembers: copy?.deleteMembers });
  const press = vi.fn(async () => ({ key: "delete" }));
  world.port.press = press;
  mountFrame(`#/cal/month/2027-01-28/e/birthday@${at}`, world, NONE, { words: month });
  const card = within(await screen.findByRole("dialog", { name: event.title }));
  fireEvent.click(card.getByRole("button", { name: "Event actions" }));
  return { menu: within(screen.getByRole("menu", { name: "Event actions" })), press };
}

it.each([
  ["Only this event", "occurrence"],
  ["This and following", "following"],
  ["All events", "record"],
])("deletes %s on a mirrored shared calendar without an organizer", async (label, kind) => {
  const { menu, press } = await familyMenu("writer");
  expect(menu.getByRole("menuitem", { name: "Edit" })).toBeTruthy();
  fireEvent.click(menu.getByRole("menuitem", { name: "Delete" }));
  const choices = within(screen.getByRole("dialog", { name: /^Delete / }));
  fireEvent.click(choices.getByRole("menuitem", { name: label }));
  await vi.waitFor(() => expect(press).toHaveBeenCalledWith(expect.objectContaining({
    kind: "calendar_event_delete", eventId: "birthday",
    scope: kind === "record" ? { kind } : { kind, at },
    audience: { organizer: null, guests: [] },
  })));
});

it("explains view-only access in the shared event menu", async () => {
  const { menu } = await familyMenu("reader");
  expect(menu.queryByRole("menuitem", { name: "Delete" })).toBeNull();
  expect(menu.getByText("You can view this calendar but not change it.")).toBeTruthy();
});
