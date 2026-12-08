import { expect, it, vi } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import { makeReader as makeCalDavReader } from "@ohmail/cal-providers/caldav";
import { namedHostRequest } from "@ohmail/cal-providers/request";
import { startCalDavStandIn } from "../packages/cal-providers/test/caldav-stand-in.js";
import { connection as googleConnection, google } from "../packages/cal-providers/test/support/google-events-fake.js";
import { rowsOfObject, type MappedRow } from "../packages/organizer/src/calendar/index.js";
import { accounts, calAttendees, calCalendars, calConnections, calEvents, calSettings, calWrites } from "@trafficflow/db";
import type { CalendarProposalAct, InvitationProposalTimes } from "@ohmail/wire";
import { sendInvitationProposal } from "../packages/services/src/calendar/proposals.js";
import { dbFor } from "../packages/services/src/context.js";
import { eq, makeCtx } from "../packages/services/test/helpers.js";
import { ME, outbox } from "../packages/services/test/_invitation-answer.js";

const uid = "planning";
const times: InvitationProposalTimes = {
  start: { kind: "instant", value: "20261201T130000Z" },
  end: { kind: "instant", value: "20261201T140000Z" },
};

async function world(provider: "google" | "caldav", serverUrl: string | undefined, imported: MappedRow) {
  const now = new Date(Date.UTC(2026, 10, 22, 12));
  const { accountId, mailboxId, db, ctx } = await makeCtx(now);
  await db.insert(accounts).values({ id: accountId });
  await db.insert(calSettings).values({ accountId, enabledAt: now });
  const [connection] = await db.insert(calConnections).values({ accountId, provider, label: "", mailboxId, serverUrl }).returning();
  const [calendar] = await db.insert(calCalendars).values({
    accountId, connectionId: connection!.id, providerId: "calendar", access: "owner",
  }).returning();
  const [event] = await db.insert(calEvents).values({
    ...imported.values, accountId, calendarId: calendar!.id,
  }).returning();
  await db.insert(calAttendees).values(imported.invitees.map((invitee) => ({ ...invitee, accountId, eventId: event!.id })));
  const box = outbox();
  const openSendAdapter = vi.fn(box.factory);
  const send = (act: CalendarProposalAct) => sendInvitationProposal(
    { ...ctx, db: dbFor(db, accountId) }, act, "imported-proposal", { send: { openSendAdapter } },
  );
  const base = { recordId: event!.id, base: event!.updatedAt.toISOString(), occurrence: "" };
  return { db, accountId, event, box, send, base };
}

it.each(["google", "icloud", "caldav"] as const)(
  "sends one counterproposal and leaves the imported %s event untouched",
  async (source) => {
    const organizer = [source + "-organizer", "calendar.example"].join("@");
    const signal = new AbortController().signal;
    const zones = intlZones();
    const page = { limit: 50, cursor: null, window: null };
    const provider = source === "google" ? "google" : "caldav";
    const dav = source === "google" ? null : await startCalDavStandIn({ autoSchedule: source === "icloud" });
    try {
      const g = google();
      const start = new Date(Date.UTC(2026, 10, 24, 10));
      const end = new Date(Date.UTC(2026, 10, 24, 11));
      const server = dav === null ? undefined : `http://127.0.0.1:${dav.port}`;
      const serverUrl = source === "icloud" ? "https://caldav.icloud.com/" : server;
      const importPage = async () => {
        if (dav === null || server === undefined) {
          return g.reader.readChanges(googleConnection, { id: "cal-1" }, null, page, signal);
        }
        const reader = makeCalDavReader({
          http: namedHostRequest({
            writes: false,
            resolver: { resolve: async () => ["127.0.0.1"] },
            policy: { kind: "own-network" },
          }),
          clock: { now: () => Date.UTC(2026, 10, 22) },
          zones,
        });
        return reader.readChanges({
          provider: "caldav", start: server + dav.paths.start,
          credential: { kind: "basic", user: dav.options.user, password: () => dav.options.password },
        }, { id: server + dav.paths.collection("studio") }, null, page, signal);
      };
      if (dav === null) {
        g.plant("planning", {
          iCalUID: uid, sequence: 4,
          organizer: { email: organizer },
          attendees: [{ email: ME, self: true, responseStatus: "tentative" }],
          start: { dateTime: start.toISOString() }, end: { dateTime: end.toISOString() },
        });
      } else {
        dav.addCalendar("studio");
        const compact = (date: Date) => date.toISOString().replaceAll("-", "").replaceAll(":", "").replace(".000", "");
        dav.put("studio", "planning.ics", [
          "BEGIN:VCALENDAR", "VERSION:2.0",
          source === "icloud" ? "PRODID:-//Apple Inc.//iCloud//EN" : "PRODID:-//Example//CalDAV//EN",
          "BEGIN:VEVENT", `UID:${uid}`, "SEQUENCE:4", `DTSTAMP:${compact(start)}`,
          `DTSTART:${compact(start)}`, `DTEND:${compact(end)}`,
          source === "icloud"
            ? `ORGANIZER;EMAIL=${organizer}:urn:uuid:124f99cb-440c-4512-83bc-cb13496d0c6f`
            : `ORGANIZER:mailto:${organizer}`,
          `ATTENDEE;PARTSTAT=TENTATIVE:mailto:${ME}`, "END:VEVENT", "END:VCALENDAR", "",
        ].join("\r\n"));
      }
      const read = await importPage();
      if (!read.ok) throw new Error(read.reason);
      const items = read.value.items.filter((item) => item.kind === "upsert");
      const mapped = rowsOfObject(items, { zones, principal: ME, ownAddresses: new Set([ME]), ownCalendar: true });
      if (!mapped.ok || mapped.rows.length !== 1) throw new Error("import needs one event");
      expect(mapped.rows[0]?.values).toMatchObject({ startsAt: start, endsAt: end, myAnswer: "tentative" });
      expect(mapped.rows[0]?.values.organizer === organizer).toBe(true);
      const w = await world(provider, serverUrl, mapped.rows[0]!);
      const act = { ...w.base, kind: "calendar_event_propose", ...times } as const;
      await expect(w.send(act)).resolves.toMatchObject({ status: "sent" });
      await expect(w.send(act)).resolves.toMatchObject({ status: "sent" });
      expect(w.box.sent).toHaveLength(1);
      expect(w.box.sent[0]?.to.length).toBe(1);
      expect(w.box.sent[0]?.to[0] === organizer).toBe(true);
      expect(w.box.sent[0]?.calendar?.method).toBe("COUNTER");
      expect(w.box.sent[0]?.calendar?.text).toContain("\r\nMETHOD:COUNTER\r\n");
      expect(w.box.sent[0]?.calendar?.text).toMatch(/\r\nDTSTART:20261201T130000Z\r\nDTEND:20261201T140000Z\r\n/);
      expect(await w.db.select().from(calWrites).where(eq(calWrites.accountId, w.accountId))).toEqual([]);
      const [after] = await w.db.select().from(calEvents).where(eq(calEvents.id, w.event.id));
      expect(JSON.stringify(after) === JSON.stringify(w.event)).toBe(true);
      expect(g.sent.every(({ method }) => method === "GET")).toBe(true);
      expect(dav?.seen.some(({ method }) => method === "PUT" || method === "DELETE") ?? false).toBe(false);
    } finally {
      await dav?.close();
    }
  },
);
