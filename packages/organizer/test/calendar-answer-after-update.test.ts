/**
 * An organizer's newer version asks the invitee again: whatever the account answered before, the
 * stored answer goes back to none once the provider says so, for each provider's own way of saying
 * it (Google's needsAction, Graph's notResponded, a CalDAV line's NEEDS-ACTION under a higher
 * SEQUENCE). The invitations then list it under To answer again.
 */
import { eventOf as viewOf, intlZones, readCalendar, DEFAULT_LIMITS } from "@ohmail/cal-core";
import type { ChangeItem, Connection, HttpPort } from "@ohmail/cal-providers";
import { makeReader as makeGoogleReader } from "@ohmail/cal-providers/google";
import { makeReader as makeMicrosoftReader, MS_GRAPH_BASE } from "@ohmail/cal-providers/microsoft";
import { describe, expect, it } from "vitest";
import { rowsOfObject } from "../src/calendar/index.js";

const zones = intlZones();
const never = new AbortController().signal;
const NOW = Date.UTC(2026, 10, 14, 12);
const ME = ["mila", "atelier.test"].join("@");
const ANNA = ["anna", "lichtgrat.test"].join("@");
const ctx = { zones, ownAddresses: new Set([ME]), principal: ME, ownCalendar: true };

const answering = (body: unknown): HttpPort => ({
  async request(url) {
    return {
      arrived: true,
      status: 200,
      header: () => null,
      body: new TextEncoder().encode(JSON.stringify(body)),
      location: null,
      url,
      hops: 0,
    };
  },
});
const signedIn = (provider: "google" | "microsoft"): Connection => ({
  provider,
  credential: { kind: "bearer", accessToken: async () => ({ ok: true, token: "t" }) },
  start: null,
});

function answerOf(items: readonly ChangeItem[]) {
  const upsert = items.find((i) => i.kind === "upsert");
  if (upsert === undefined) throw new Error("nothing read");
  const mapped = rowsOfObject([upsert as Extract<ChangeItem, { kind: "upsert" }>], ctx);
  if (!mapped.ok) throw new Error(mapped.reason);
  return mapped.rows.map((row) => [row.values.sequence, row.values.myAnswer]);
}

describe("the organizer's next version asks again", () => {
  it("Google: an accepted invitation the organizer moves reads as unanswered", async () => {
    const read = async (sequence: number, responseStatus: string) => {
      const event = {
        id: "evt",
        iCalUID: "evt@x.test",
        status: "confirmed",
        sequence,
        summary: "Glaze review",
        start: { dateTime: "2026-11-19T09:00:00+01:00", timeZone: "Europe/Zurich" },
        end: { dateTime: "2026-11-19T10:00:00+01:00", timeZone: "Europe/Zurich" },
        organizer: { email: ANNA },
        attendees: [
          { email: ANNA, organizer: true, responseStatus: "accepted" },
          { email: ME, self: true, responseStatus },
        ],
      };
      const reader = makeGoogleReader({
        http: answering({ items: [event], nextSyncToken: "s" }),
        clock: { now: () => NOW },
        zones,
      });
      const answer = await reader.readChanges(
        signedIn("google"),
        { id: "cal-1" },
        null,
        { limit: 250, cursor: null, window: null },
        never,
      );
      if (!answer.ok) throw new Error(answer.reason);
      return answerOf(answer.value.items);
    };
    expect(await read(1, "accepted")).toEqual([[1, "accepted"]]);
    expect(await read(2, "needsAction")).toEqual([[2, "none"]]);
  });

  it("Microsoft: the account's own copy that Graph says is not responded to reads as unanswered", async () => {
    const read = async (response: string) => {
      const at = {
        start: { dateTime: "2026-11-19T08:00:00", timeZone: "UTC" },
        end: { dateTime: "2026-11-19T09:00:00", timeZone: "UTC" },
        originalStartTimeZone: "UTC",
      };
      const event = {
        id: "evt",
        type: "singleInstance",
        changeKey: response,
        subject: "Glaze review",
        ...at,
        isOrganizer: false,
        organizer: { emailAddress: { address: ANNA } },
        attendees: [{ type: "required", emailAddress: { address: ME }, status: { response: "none" } }],
        responseStatus: { response, time: "2026-11-14T10:00:00Z" },
      };
      const body = {
        value: [event],
        "@odata.deltaLink": `${MS_GRAPH_BASE}/me/calendars/cal-1/calendarView/delta?done=1`,
      };
      const reader = makeMicrosoftReader({
        http: answering(body),
        clock: { now: () => NOW },
        zones,
        graphBase: MS_GRAPH_BASE,
      });
      const window = {
        start: { kind: "instant" as const, epochMs: Date.UTC(2026, 10, 16) },
        end: { kind: "instant" as const, epochMs: Date.UTC(2026, 11, 1) },
      };
      const answer = await reader.readChanges(
        signedIn("microsoft"),
        { id: "cal-1" },
        null,
        { limit: 250, cursor: null, window },
        never,
      );
      if (!answer.ok) throw new Error(answer.reason);
      return answerOf(answer.value.items);
    };
    expect(await read("accepted")).toEqual([[0, "accepted"]]);
    expect(await read("notResponded")).toEqual([[0, "none"]]);
  });

  it("CalDAV and iCloud: the organizer's higher SEQUENCE with the line back at NEEDS-ACTION reads as unanswered", () => {
    const text = (sequence: number, partstat: string) =>
      [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//Apple Inc.//iCloud 2610B39//EN",
        "BEGIN:VEVENT",
        "UID:evt@x.test",
        "DTSTAMP:20261114T100000Z",
        "DTSTART:20261119T080000Z",
        "DTEND:20261119T090000Z",
        "SUMMARY:Glaze review",
        `SEQUENCE:${sequence}`,
        `ORGANIZER;EMAIL=${ANNA}:urn:uuid:a1b2c3d4-0000-4000-8000-000000000001`,
        `ATTENDEE;PARTSTAT=ACCEPTED;ROLE=CHAIR:mailto:${ANNA}`,
        `ATTENDEE;PARTSTAT=${partstat};RSVP=TRUE;SCHEDULE-STATUS=2.0:mailto:${ME}`,
        "END:VEVENT",
        "END:VCALENDAR",
        "",
      ].join("\r\n");
    const read = (sequence: number, partstat: string) => {
      const parsed = readCalendar(text(sequence, partstat), DEFAULT_LIMITS);
      if (!parsed.ok) throw new Error("unreadable");
      const event = viewOf(parsed.calendar.events[0]!.component);
      return answerOf([
        { kind: "upsert", id: "evt.ics", version: `"${sequence}"`, event, text: text(sequence, partstat) },
      ]);
    };
    expect(read(1, "ACCEPTED")).toEqual([[1, "accepted"]]);
    expect(read(2, "NEEDS-ACTION")).toEqual([[2, "none"]]);
  });
});
