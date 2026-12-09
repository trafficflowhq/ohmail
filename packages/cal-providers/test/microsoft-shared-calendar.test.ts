/**
 * Microsoft's writer on a calendar another person owns and shares with the account to edit (`canEdit`, an `owner` that is
 * not the account), against the bench's double of Graph with that calendar added to its seed. An event is made there under
 * that calendar's own path, and one its owner organizes is changed against its own tag. Built against the double only:
 * whether Graph takes a change of such an event at `/me/events/{id}` is not proven at Microsoft.
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { intlZones, wall, zoned } from "@ohmail/cal-core";
import type { HostResolver } from "@trafficflow/core/net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeReader, makeWriter, microsoftHosts } from "../src/microsoft/index.js";
import type { CalendarReader, CalendarWriter, Connection, EventDraft, WriteAnswer } from "../src/port.js";
import { fixedHostRequest, type HttpPort } from "../src/request/index.js";
// @ts-expect-error a plain module
import { startMsDouble } from "./support/ms-double.mjs";

const NOW = Date.UTC(2026, 10, 15, 9, 0, 0);
const KEY = "fedcba9876543210fedcba9876543210";
const zones = intlZones();
const never = new AbortController().signal;
const NOBODY: HostResolver = { resolve: async () => [] };
const ANNA = { name: "Anna Keller", address: ["anna", "lichtgrat.example"].join("@") };
const SHARED = { id: "cal-anna-workshop" };
const guest = ["guest", "lichtgrat.example"].join("@");
const meetingId = "shared-meeting";
const attendeeId = "shared-attendee";

let double: { base: string; token: string; close: () => Promise<void> };
let writer: CalendarWriter;
let reader: CalendarReader;
const sent: { method: string; path: string; ifMatch: string | null }[] = [];

beforeAll(async () => {
  const seed = JSON.parse(
    readFileSync(fileURLToPath(new URL("./support/ms-seed.json", import.meta.url)), "utf8"),
  ) as {
    calendars: Record<string, unknown>[];
    events: Record<string, unknown>[];
  };
  seed.calendars.push({
    id: SHARED.id,
    name: "Anna's workshop",
    color: "lightBlue",
    isDefaultCalendar: false,
    canEdit: true,
    canShare: false,
    canViewPrivateItems: false,
    owner: ANNA,
  });
  seed.events.push({
    id: "evt-anna-firing",
    calendarId: SHARED.id,
    subject: "Raku firing",
    bodyPreview: "",
    start: { dateTime: "2026-11-27T14:00:00", timeZone: "Europe/Zurich" },
    end: { dateTime: "2026-11-27T16:00:00", timeZone: "Europe/Zurich" },
    isOrganizer: false,
    organizer: { emailAddress: ANNA },
    attendees: [],
  });
  for (const [id, isOrganizer] of [
    [meetingId, true],
    [attendeeId, false],
  ] as const) {
    seed.events.push({
      id,
      isOrganizer,
      calendarId: SHARED.id,
      subject: "Studio booking",
      start: { dateTime: new Date(Date.UTC(2026, 10, 27, 14)).toISOString().slice(0, -1), timeZone: "UTC" },
      end: { dateTime: new Date(Date.UTC(2026, 10, 27, 16)).toISOString().slice(0, -1), timeZone: "UTC" },
      organizer: { emailAddress: ANNA },
      attendees: [
        { emailAddress: { address: guest }, type: "required", status: { response: "tentativelyAccepted" } },
      ],
    });
  }
  const seedPath = join(mkdtempSync(join(tmpdir(), "ms-shared-")), "seed.json");
  writeFileSync(seedPath, JSON.stringify(seed));
  double = await startMsDouble({ port: 0, seedPath });
  const real = fixedHostRequest(microsoftHosts(double.base), {
    writes: true,
    resolver: NOBODY,
    policy: { kind: "own-network" },
  });
  const seeing: HttpPort = {
    request(url, o) {
      const { pathname } = new URL(url);
      sent.push({
        method: o.method,
        path: pathname,
        ifMatch: o.precondition?.kind === "unchanged" ? o.precondition.tag : null,
      });
      return real.request(url, o);
    },
  };
  writer = makeWriter({ http: seeing, clock: { now: () => NOW }, zones, graphBase: double.base });
  reader = makeReader({ http: real, clock: { now: () => NOW }, zones, graphBase: double.base });
});
afterAll(() => double?.close());

const signedIn = (): Connection => ({
  provider: "microsoft",
  credential: { kind: "bearer", accessToken: async () => ({ ok: true, token: double.token }) },
  start: null,
});
const draft = (): EventDraft => ({
  start: zoned(wall(2026, 11, 28, 9), "Europe/Zurich"),
  end: zoned(wall(2026, 11, 28, 10), "Europe/Zurich"),
  summary: "Glaze mixing",
  description: null,
  location: null,
  url: null,
  busy: true,
  private: false,
  rule: null,
  organizer: null,
  attendees: [],
  alarms: [],
});
const word = (a: WriteAnswer): string => (a.ok ? "ok" : a.reason);

describe("Microsoft's writer on another person's calendar the account may edit", () => {
  it("is listed writable and not the account's own", async () => {
    const listed = await reader.listCalendars(signedIn(), never);
    const shared = listed.ok ? listed.value.find((c) => c.id === SHARED.id) : undefined;
    expect([shared?.writable, shared?.owned]).toEqual([true, undefined]);
  });

  it("makes an event there, and changes one its owner organizes, under that calendar's own path and the event's own tag", async () => {
    const made = await writer.create(signedIn(), SHARED, { key: { hex: KEY }, event: draft() }, never);
    expect(word(made)).toBe("ok");
    const page = await reader.readChanges(
      signedIn(),
      SHARED,
      null,
      {
        limit: 250,
        cursor: null,
        window: {
          start: { kind: "instant", epochMs: Date.UTC(2026, 10, 1) },
          end: { kind: "instant", epochMs: Date.UTC(2027, 1, 1) },
        },
      },
      never,
    );
    if (!page.ok) throw new Error(page.reason);
    const theirs = page.value.items.find((i) => i.kind === "upsert" && i.id === "evt-anna-firing");
    if (theirs?.kind !== "upsert") throw new Error("the calendar holder's event was not read");
    expect(theirs.event.organizer?.email).toBe(ANNA.address);
    const changed = await writer.change(
      signedIn(),
      SHARED,
      { id: theirs.id, version: theirs.version, text: null, occurrence: null },
      { summary: "Raku firing, moved" },
      never,
    );
    expect(word(changed)).toBe("ok");
    // Made in that calendar; the calendar holder's event changed by its own id, against the tag it was read with.
    const writes = sent.filter((s) => s.method !== "GET");
    expect(writes.map((s) => [s.method, s.ifMatch])).toEqual([
      ["POST", null],
      ["PATCH", theirs.version],
    ]);
    expect(writes[0]!.path).toBe(`/v1.0/me/calendars/${SHARED.id}/events`);
    expect(writes[1]!.path.endsWith("/events/evt-anna-firing")).toBe(true);
  });

  it("changes shared organizer details without replacing guests and refuses a shared attendee copy", async () => {
    const page = await reader.readChanges(
      signedIn(),
      SHARED,
      null,
      {
        limit: 250,
        cursor: null,
        window: {
          start: { kind: "instant", epochMs: Date.UTC(2026, 10, 1) },
          end: { kind: "instant", epochMs: Date.UTC(2027, 1, 1) },
        },
      },
      never,
    );
    if (!page.ok) throw new Error(page.reason);
    const audience = { organizer: ANNA.address, guests: [guest] };
    const changesBefore = sent.filter(({ method }) => method === "PATCH").length;
    for (const id of [attendeeId, meetingId]) {
      const event = page.value.items.find((item) => item.kind === "upsert" && item.id === id);
      if (event?.kind !== "upsert") throw new Error("Shared meeting was not read");
      const answer = await writer.change(
        signedIn(),
        SHARED,
        {
          id,
          version: event.version,
          text: null,
          occurrence: null,
          sharedCopy: true,
          audience,
        },
        { summary: "Updated booking" },
        never,
      );
      if (id === attendeeId) {
        expect(word(answer)).toBe("read_only");
      } else {
        expect(answer).toMatchObject({
          ok: true,
          items: [
            {
              event: {
                summary: "Updated booking",
                attendees: [{ email: guest, partstat: "TENTATIVE" }],
              },
            },
          ],
        });
      }
    }
    expect(sent.filter(({ method }) => method === "PATCH").slice(changesBefore)).toMatchObject([
      { path: `/v1.0/me/calendars/${SHARED.id}/events/${meetingId}` },
    ]);
  });
});
