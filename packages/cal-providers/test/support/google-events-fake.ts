import type { IncomingMessage } from "node:http";
import { Readable } from "node:stream";
import { intlZones, parseDateTime, resolveWall } from "@ohmail/cal-core";
import type { HostResolver, PinnedRequestOptions, PinnedResponse } from "@trafficflow/core/net";
import { makeReader, makeWriter } from "../../src/google/index.js";
import { GOOGLE_HOSTS } from "../../src/google/hosts.js";
import { guardedRequest } from "../../src/request/guarded.js";
import type { Connection } from "../../src/port.js";

const ZONES = intlZones();
export const NOW = Date.UTC(2026, 10, 15, 9, 0, 0);
export const connection: Connection = {
  provider: "google",
  start: null,
  credential: { kind: "bearer", accessToken: async () => ({ ok: true, token: "short-lived" }) },
};

interface Sent {
  readonly method: string;
  readonly url: string;
  readonly ifMatch: string | null;
  readonly ifNoneMatch: string | null;
  readonly authorization: string | null;
  readonly body: Record<string, unknown> | null;
  readonly headers: readonly string[];
}

/** Google's events API for one calendar, as its reference answers: a store of records by id, each with its tag. */
export function google(
  o: {
    refuse?: (s: Sent) => { status: number; body?: unknown; headers?: Record<string, string> } | null;
    fixes?: boolean;
    noTags?: boolean;
    defaultReminders?: readonly { method: string; minutes: number }[];
    calendarId?: string;
    losePatch?: (id: string) => boolean;
    loseMove?: (id: string) => boolean;
    /**
     * What a move leaves on the calendar the event left, as Google's Events page says: a cancelled event
     * "where only the id field is guaranteed to be populated" (the default here is nothing, which is what
     * that event becomes once it has disappeared), or the guest's copy of an organizer who is a guest too.
     */
    moveLeaves?: "cancelled" | "guest";
    omitPatchAttendees?: boolean;
    inheritSeriesPatches?: boolean;
    /** The person's access to the calendar, as Google's event list names it. */
    accessRole?: "owner" | "writer" | "reader" | "freeBusyReader";
  } = {},
) {
  const records = new Map<string, Record<string, unknown>>();
  const destinations = new Map<string, Map<string, Record<string, unknown>>>();
  /** What a move left on this calendar: the cancelled event its id still answers with. */
  const left = new Map<string, Record<string, unknown>>();
  const generated = new Map<string, Record<string, unknown>>();
  const sent: Sent[] = [];
  let n = 1;
  const tagged = (r: Record<string, unknown>): Record<string, unknown> =>
    o.noTags === true ? { ...r, etag: undefined } : r;
  /** Google sends local times back as timestamps, including the offset for that date. */
  const withOffset = (t: unknown): unknown => {
    const v = t as { dateTime?: string; timeZone?: string } | undefined;
    if (!v?.dateTime || !v.timeZone || !/T\d{2}:\d{2}:\d{2}$/.test(v.dateTime)) return t;
    const read = parseDateTime(v.dateTime.replaceAll("-", "").replaceAll(":", ""));
    const epoch = read && resolveWall(read.wall, v.timeZone, ZONES);
    return epoch === null ? t : { ...v, dateTime: new Date(epoch).toISOString() };
  };
  const stored = (b: Record<string, unknown>): Record<string, unknown> => ({
    ...b,
    ...(b.start === undefined ? {} : { start: withOffset(b.start) }),
    ...(b.end === undefined ? {} : { end: withOffset(b.end) }),
  });
  const reply = (status: number, body?: unknown, headers: Record<string, string> = {}): PinnedResponse => ({
    status,
    headers: { "content-type": "application/json", ...headers },
    stream: Readable.from([
      Buffer.from(body === undefined ? "" : JSON.stringify(body)),
    ]) as unknown as IncomingMessage,
  });
  const request = async (url: string, opts: PinnedRequestOptions): Promise<PinnedResponse> => {
    const h = (opts.headers ?? {}) as Record<string, string>;
    const s: Sent = {
      method: opts.method ?? "GET",
      url,
      ifMatch: h["if-match"] ?? null,
      ifNoneMatch: h["if-none-match"] ?? null,
      authorization: h.authorization ?? null,
      body:
        opts.body === undefined ? null : JSON.parse(Buffer.from(opts.body as Uint8Array).toString("utf8")),
      headers: Object.keys(h).sort(),
    };
    sent.push(s);
    const refused = o.refuse?.(s);
    if (refused) return reply(refused.status, refused.body, refused.headers);
    const u = new URL(url);
    const pathParts = /^\/calendar\/v3\/calendars\/([^/]+)\/events(.*)$/.exec(u.pathname);
    if (!pathParts) return reply(404);
    const [, calendar, path] = pathParts as [string, string, string];
    if (calendar !== (o.calendarId ?? "cal-1")) {
      const event = destinations.get(calendar)?.get(decodeURIComponent(path.slice(1)));
      return s.method === "GET" && event ? reply(200, tagged(event)) : reply(404);
    }
    const id = decodeURIComponent(path.split("/")[1] ?? "");
    // "The get method always returns them": what a move left behind is read by its id, cancelled.
    if (s.method === "GET" && path === `/${path.split("/")[1]}` && left.has(id) && !records.has(id))
      return reply(200, left.get(id));
    const held = records.get(id) ?? [...generated.values()].find((event) => event.id === id);
    if (s.method === "GET" && path === "" && u.searchParams.get("singleEvents") === "false")
      return reply(200, {
        accessRole: o.accessRole ?? "owner",
        ...(o.defaultReminders && { defaultReminders: o.defaultReminders }),
        items: [...records.values()].map(tagged),
        nextSyncToken: "events-read",
      });
    if (s.method === "POST" && path === "") {
      const want = String(s.body!.id);
      const organizer = records.get("series")?.organizer;
      if (records.has(want))
        return reply(409, { error: { code: 409, message: "The requested identifier already exists." } });
      const made = {
        kind: "calendar#event",
        ...stored(s.body!),
        ...(organizer === undefined ? {} : { organizer }),
        id: want,
        etag: `"${n++}"`,
        status: "confirmed",
        iCalUID: `${want}@google.com`,
        updated: "2026-11-15T09:00:00.000Z",
        created: "2026-11-15T09:00:00.000Z",
        sequence: 0,
      };
      records.set(want, made);
      return reply(200, tagged(made));
    }
    if (s.method === "POST" && path.endsWith("/move")) {
      const destination = u.searchParams.get("destination");
      if (!held || !destination) return reply(404);
      const events = destinations.get(destination) ?? new Map();
      destinations.set(destination, events);
      // "Moves an event to another calendar, i.e. changes an event's organizer": there the calendar is the organizer of its copy.
      const moved = { ...held, organizer: { email: destination, self: true } };
      events.set(id, moved);
      records.delete(id);
      if (o.moveLeaves === "cancelled")
        left.set(id, { kind: "calendar#event", id, etag: `"${n++}"`, status: "cancelled" });
      if (o.moveLeaves === "guest")
        records.set(id, { ...moved, etag: `"${n++}"`, organizer: { email: destination } });
      if (o.loseMove?.(id)) throw Object.assign(new Error("lost reply"), { code: "ECONNRESET" });
      return reply(200, tagged(moved));
    }
    if (held === undefined)
      return reply(s.method === "DELETE" ? 410 : 404, { error: { code: 404, message: "Not Found" } });
    if (held.status === "cancelled")
      return reply(410, { error: { code: 410, message: "Resource has been deleted" } });
    if (s.method === "GET" && path.endsWith("/instances")) {
      const original = u.searchParams.get("originalStart");
      const atOriginal = (event: Record<string, unknown>) => {
        if (event.recurringEventId !== id) return false;
        const when = event.originalStartTime as { date?: string; dateTime?: string };
        return (
          original === when.date ||
          (when.dateTime !== undefined && Date.parse(original ?? "") === Date.parse(when.dateTime))
        );
      };
      const exceptions = [...records.values()].filter(atOriginal);
      return reply(200, {
        items: (exceptions.length > 0 ? exceptions : [...generated.values()].filter(atOriginal)).map(tagged),
      });
    }
    if (s.method === "GET") return reply(200, tagged(held));
    if (s.ifMatch !== null && s.ifMatch !== held.etag)
      return reply(412, { error: { code: 412, message: "Precondition Failed" } });
    if (s.method === "PATCH") {
      const patch = stored(s.body!);
      // A patch merges nested fields. Only an explicit null removes the previous time format.
      for (const field of ["start", "end"]) {
        if (!patch[field]) continue;
        const time = { ...(held[field] as object), ...(patch[field] as object) } as Record<string, unknown>;
        for (const name of Object.keys(time)) if (time[name] === null) delete time[name];
        if (time.date && time.dateTime) return reply(400, { error: { code: 400, message: "Invalid time" } });
        patch[field] = time;
      }
      if (
        patch.attendeesOmitted === true &&
        Array.isArray(patch.attendees) &&
        Array.isArray(held.attendees)
      ) {
        const replies = new Map(patch.attendees.map((person) => [person.email, person.responseStatus]));
        patch.attendees = held.attendees.map((person) =>
          replies.has(person.email) ? { ...person, responseStatus: replies.get(person.email) } : person,
        );
        delete patch.attendeesOmitted;
      }
      const next = {
        ...held,
        ...patch,
        etag: `"${n++}"`,
        sequence: Number(held.sequence ?? 0) + 1,
      };
      records.set(id, next);
      if (o.inheritSeriesPatches && Array.isArray(held.recurrence)) {
        for (const [childId, child] of records) {
          if (child.recurringEventId !== id || child.status === "cancelled") continue;
          const inherited = Object.fromEntries(
            Object.entries(stored(s.body!)).filter(
              ([field]) => JSON.stringify(child[field]) === JSON.stringify(held[field]),
            ),
          );
          records.set(childId, { ...child, ...inherited, etag: `"${n++}"`, sequence: next.sequence });
        }
      }
      if (o.losePatch?.(id)) throw Object.assign(new Error("lost reply"), { code: "ECONNRESET" });
      return reply(200, tagged(o.omitPatchAttendees ? { ...next, attendees: undefined } : next));
    }
    if (s.method === "DELETE") {
      records.set(id, { ...held, status: "cancelled", etag: `"${n++}"` });
      return reply(204);
    }
    return reply(400);
  };
  const resolver: HostResolver = { resolve: async () => ["203.0.114.7"] };
  const http = guardedRequest({
    resolver,
    request,
    policy: { kind: "cloud" },
    hosts: GOOGLE_HOSTS,
    writes: true,
    limits: { connectMs: 2_000, totalMs: 4_000, maxRedirects: 0, maxBodyBytes: 1024 * 1024 },
  });
  const writer = makeWriter({ fixes: o.fixes === true, http, clock: { now: () => NOW }, zones: ZONES });
  /** An event Google holds, as if a reading had stored it. */
  const plant = (id: string, over: Record<string, unknown> = {}): { id: string; version: string } => {
    const r = {
      kind: "calendar#event",
      id,
      etag: `"${n++}"`,
      status: "confirmed",
      summary: "Kiln check",
      iCalUID: `${id}@google.com`,
      start: { dateTime: "2026-11-18T10:00:00+01:00", timeZone: "Europe/Zurich" },
      end: { dateTime: "2026-11-18T11:00:00+01:00", timeZone: "Europe/Zurich" },
      updated: "2026-11-14T09:00:00.000Z",
      sequence: 0,
      ...over,
    };
    records.set(id, r);
    return { id, version: String(r.etag) };
  };
  const reader = makeReader({ http, clock: { now: () => NOW }, zones: ZONES });
  return { writer, reader, http, records, destinations, left, generated, sent, plant };
}
