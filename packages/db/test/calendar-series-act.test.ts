import { expect, it } from "vitest";
import { parseCalendarAct, parseWritePayload, writePayloadOf } from "../src/calendar/write-act.js";

const id = "00000000-0000-4000-8000-000000000001";
const next = "00000000-0000-4000-8000-000000000002";
const at = String(Date.UTC(2026, 10, 17, 8));
const organizer = ["owner", "example.test"].join("@");
const guest = ["invitee", "example.test"].join("@");
const audience = { organizer, guests: [guest] };
const edit = { kind: "calendar_event_update", eventId: id, base: "2026-11-16T00:00:00.000Z", change: { title: "New firing" }, audience };

const invitationEvent = {
  title: "Changed Teams meeting",
  start: { kind: "zoned", value: "20261211T110000", zone: "W. Europe Standard Time" },
  end: { kind: "zoned", value: "20261211T120000", zone: "W. Europe Standard Time" },
  notes: null,
  place: null,
  callLink: null,
  busy: true,
  private: false,
  repeat: null,
  invitees: [],
  alarms: [],
} as const;

it.each([
  { kind: "occurrence", at },
  { kind: "following", at, newEventId: next },
  { kind: "record" },
])("keeps the confirmed audience on the $kind scope", (scope) => {
  expect(parseCalendarAct({ ...edit, scope })).toEqual({ ...edit, scope });
});

it("keeps rejecting a scoped change that replaces invitees", () => {
  expect(parseCalendarAct({ ...edit, scope: { kind: "occurrence", at }, change: { invitees: [] } })).toBeNull();
});

it("keeps the source invitation on a filing update through the stored write", () => {
  const update = {
    kind: "calendar_event_update", eventId: id, base: edit.base, scope: { kind: "record" },
    change: { busy: false }, invitationMessageId: next,
  };
  const act = parseCalendarAct(update);
  expect(act).toEqual(update);
  if (!act) throw new Error("filing update could not be read");
  const payload = writePayloadOf(act, null, null);
  expect(parseWritePayload(payload)).toEqual(payload);
});

it("accepts an Exchange Windows time-zone name on an invitation filing", () => {
  const act = {
    kind: "calendar_event_create",
    eventId: id,
    calendarId: next,
    event: invitationEvent,
    invitationMessageId: next,
  };
  expect(parseCalendarAct(act)).toEqual(act);
  expect(
    parseCalendarAct({
      ...act,
      event: {
        ...invitationEvent,
        start: { ...invitationEvent.start, zone: "Pacific Standard Time (Mexico)" },
        end: { ...invitationEvent.end, zone: "Pacific Standard Time (Mexico)" },
      },
    }),
  ).not.toBeNull();
});

it("reads a current continuation for a personal series from an older client", () => {
  const first = parseCalendarAct({
    kind: "calendar_event_create",
    eventId: next,
    calendarId: id,
    event: {
      title: "Continued term",
      start: { kind: "date", value: "20261120" },
      end: { kind: "date", value: "20261121" },
      notes: null,
      place: null,
      callLink: null,
      busy: true,
      private: false,
      repeat: "FREQ=DAILY;COUNT=3",
      invitees: [],
      alarms: [],
    },
  });
  if (!first) throw new Error("continuation fixture could not be read");
  const payload = writePayloadOf(first, id, {
    of: "continue",
    n: 2,
    from: { eventId: id, at, named: ["title"], personalSeries: true, confirmed: true },
  });
  expect(parseWritePayload(payload)).toEqual(payload);
});
