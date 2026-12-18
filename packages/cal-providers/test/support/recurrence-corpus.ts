import {
  eventOf,
  expandSeries,
  instant,
  intlZones,
  momentOrUtc,
  MS_PER_DAY,
  newEventComponent,
  parseRRule,
  recurrenceKeyOf,
  recurrenceKeyString,
  seriesOf,
  wall,
  wallIn,
  wallInstants,
  zoned,
  type EventTime,
  type DraftRepeatShape,
} from "@ohmail/cal-core";
import { expect } from "vitest";
import * as dav from "../../src/caldav/index.js";
import * as graph from "../../src/microsoft/index.js";
import type {
  CalendarReader,
  CalendarWriter,
  ChangeItem,
  Connection,
  EventDraft,
  WriteAnswer,
  WriteTarget,
} from "../../src/port.js";
import { fixedHostRequest, namedHostRequest } from "../../src/request/index.js";
import { repeatShapesForDraft } from "../../src/repeat-shapes.js";
import { startCalDavStandIn } from "../caldav-stand-in.js";
import { connection, google, NOW } from "./google-events-fake.js";
// @ts-expect-error plain module
import { startMsDouble } from "./ms-double-server.mjs";

const zones = intlZones();
const signal = new AbortController().signal;
const ms = (t: EventTime) => momentOrUtc(t, zones);
const day = MS_PER_DAY;
const dates = {
  "day-29": wall(2027, 1, 29, 9),
  "day-30": wall(2027, 1, 30, 9),
  "day-31": wall(2027, 1, 31, 9),
  leap: wall(2028, 2, 29, 9),
  gap: wall(2027, 3, 28, 1, 45),
  "fold-first": wall(2027, 10, 31, 2, 15),
  "fold-second": wall(2027, 10, 31, 2, 15),
  midnight: wall(2027, 1, 18),
  trip: wall(2027, 1, 18, 20),
  half: wall(2027, 1, 18, 9),
  outside: wall(2027, 1, 18, 9),
  "leap-midnight": wall(2028, 2, 29),
  "leap-half": wall(2032, 2, 29, 9),
};
type DateCase = keyof typeof dates;
const rules = {
  daily: "DAILY",
  weekly: "WEEKLY",
  monthly_by_date: "MONTHLY",
  yearly_by_date: "YEARLY",
  every_n_days: "DAILY;INTERVAL=3",
  weekdays: "WEEKLY;BYDAY=MO,TU,WE,TH,FR",
  weeks_on_days: "WEEKLY;INTERVAL=2;BYDAY=MO,TH",
  monthly_late_date: "MONTHLY",
  monthly_nth_weekday: "MONTHLY;BYDAY=3MO",
  monthly_last_weekday: "MONTHLY;BYDAY=-1SU",
  yearly_by_weekday: "YEARLY;BYMONTH=1;BYDAY=3MO",
  yearly_leap_date: "YEARLY",
};
type Place = "google" | "microsoft" | "caldav:local";
type Cell = { place: Place; shape: DraftRepeatShape; date: DateCase };
export function cases(place: Place): Cell[] {
  return repeatShapesForDraft(place).flatMap((shape) => {
    const base = shape.split("/")[0]!;
    const selected: DateCase[] = ["daily", "weekly", "monthly_by_date", "yearly_by_date"].includes(base)
      ? (Object.keys(dates).slice(0, 11) as DateCase[])
      : base === "yearly_leap_date"
        ? ["leap-midnight", "leap-half"]
        : base === "monthly_late_date"
          ? ["day-29", "day-31"]
          : base === "monthly_last_weekday"
            ? ["day-31", "fold-first"]
            : ["midnight", "half"];
    return selected.map((date) => ({ place, shape, date }));
  });
}
type Bench = {
  c: Connection;
  cal: { id: string };
  writer: CalendarWriter;
  reader: CalendarReader;
  generate?: (id: string, start: number, end: number) => void;
  close: () => Promise<void>;
};
export async function bench(
  place: Place,
  fixes: boolean,
  options?: { schedule: boolean; invitation: boolean },
): Promise<Bench> {
  const common = { clock: { now: () => NOW }, zones, fixes };
  const way = {
    writes: true,
    policy: { kind: "own-network" as const },
    resolver: { resolve: async () => ["127.0.0.1"] },
  };
  if (place === "google") {
    const g = google({ fixes });
    return {
      c: connection,
      cal: { id: "cal-1" },
      writer: g.writer,
      reader: g.reader,
      generate(id, start, end) {
        const time = (t: number) => ({
          dateTime: new Date(t).toISOString(),
          timeZone: (g.records.get(id)!.start as { timeZone: string }).timeZone,
        });
        g.generated.set(id, {
          ...g.records.get(id),
          id: "generated-" + start,
          recurringEventId: id,
          recurrence: undefined,
          originalStartTime: time(start),
          start: time(start),
          end: time(end),
        });
      },
      async close() {
        if (options?.invitation) return;
        // Google requests updates even on personal events. Check the audience throughout the script.
        expect(
          g.sent.filter(
            (s) =>
              new URL(s.url).searchParams.get("sendUpdates") === "all" &&
              (s.body?.attendees as unknown[] | undefined)?.length,
          ),
        ).toHaveLength(0);
        for (const record of g.records.values()) expect(record.attendees ?? []).toEqual([]);
      },
    };
  }
  if (place === "microsoft") {
    const sends: string[] = [];
    const server = await startMsDouble({
      port: 0,
      deterministic: true,
      prepare(seed: { events: unknown[] }) {
        seed.events = [];
      },
      seen({ path, body }: { path: string; body: { attendees?: unknown[] } }) {
        if (/\/(cancel|accept|tentativelyAccept|decline)$/.test(path) || body?.attendees?.length)
          sends.push(path);
      },
    });
    const transport = fixedHostRequest(graph.microsoftHosts(server.base), way);
    // The guarded port accepts conditional cancellation only over HTTPS.
    // Graph's action is stubbed here, never forwarded to the HTTP double.
    const http: import("../../src/request/index.js").HttpPort = {
      request: async (url, req) => {
        if (options?.invitation && url.endsWith("/cancel")) {
          expect(req.method).toBe("POST");
          expect(req.precondition?.kind).toBe("unchanged");
          expect(JSON.parse(req.body!)).toEqual({ comment: "Practice cancelled" });
          return {
            arrived: true,
            status: 202,
            url,
            header: () => null,
            location: null,
            hops: 0,
            body: new Uint8Array(),
          };
        }
        return transport.request(url, req);
      },
    };
    const deps = {
      ...common,
      graphBase: server.base,
      http,
    };
    return {
      c: {
        provider: place,
        start: null,
        credential: { kind: "bearer", accessToken: async () => ({ ok: true, token: server.token }) },
      },
      cal: { id: "cal-studio" },
      writer: graph.makeWriter(deps),
      reader: graph.makeReader(deps),
      async close() {
        await server.close();
        if (options?.invitation) return;
        expect(sends).toHaveLength(0);
      },
    };
  }
  const server = await startCalDavStandIn({ autoSchedule: options?.schedule ?? true });
  server.addCalendar("studio");
  const base = "http://127.0.0.1:" + server.port;
  const deps = { ...common, http: namedHostRequest(way) };
  return {
    c: {
      provider: "caldav",
      start: base + server.paths.start,
      credential: { kind: "basic", user: server.options.user, password: () => server.options.password },
    },
    cal: { id: base + server.paths.collection("studio") },
    writer: dav.makeWriter(deps),
    reader: dav.makeReader(deps),
    async close() {
      await server.close();
      if (options?.invitation) return;
      expect(
        server.seen.filter((s) => s.method === "POST" || /ATTENDEE|METHOD:REQUEST/.test(s.body)),
      ).toHaveLength(0);
    },
  };
}

type Item = Extract<ChangeItem, { kind: "upsert" }>;
class Refusal extends Error {}
function accepted(a: WriteAnswer) {
  if (!a.ok) throw new Refusal(a.reason);
}
async function read(b: Bench, startMs: number, endMs: number, viewerZone: string) {
  const items: ChangeItem[] = [];
  const seen: number[] = [];
  let cursor: string | null = null;
  do {
    const result = await b.reader.readChanges(
      b.c,
      b.cal,
      null,
      { limit: 100, cursor, window: { start: instant(startMs), end: instant(endMs) } },
      signal,
    );
    if (!result.ok) throw new Refusal(result.reason);
    const page = result.value;
    expect(page.left.map((i) => i.reason)).toEqual([]);
    items.push(...page.items);
    if (page.expanded) seen.push(...page.expanded.seen.map((i) => ms(i.originalStart)));
    cursor = page.cursor.kind === "more" ? page.cursor.value : null;
  } while (cursor);
  const upserts = items.filter((i): i is Item => i.kind === "upsert");
  const days = seriesOf(
    upserts.map((i) => i.event),
    zones,
  ).flatMap((s) => {
    const cancelled = new Set<string>();
    for (const i of items)
      if (i.kind === "cancelled_occurrence" && i.uid === s.uid)
        cancelled.add(recurrenceKeyString(recurrenceKeyOf(i.originalStart, zones)));
    const expanded = expandSeries({ ...s, cancelled }, { startMs, endMs, viewerZone }, zones);
    expect(expanded.capped).toBe(false);
    return expanded.occurrences
      .filter((o) => b.c.provider !== "microsoft" || seen.includes(Number(recurrenceKeyString(o.key))))
      .map((o) => [Number(recurrenceKeyString(o.key)), ms(o.start), ms(o.end), o.event.summary]);
  });
  if (b.c.provider === "microsoft") expect(days.length).toBe(seen.length);
  return { days, upserts };
}
const hour = 3600000;
function scriptDraft({ date, shape }: Cell) {
  const [base, end] = shape.split("/");
  const zone = date.endsWith("half") ? "Asia/Kolkata" : date === "trip" ? "Asia/Tokyo" : "Europe/Zurich";
  const w = dates[date];
  const rule = parseRRule("FREQ=" + rules[base as keyof typeof rules])!;
  const draft = (shift: number) => {
    const start = zoned(
      { ...w, hour: date.startsWith("fold") ? 9 + shift : w.hour + (date === "gap" ? 2 : 1) * shift },
      zone,
    );
    const finish = zoned(wallIn(ms(start) + hour / 2, zone, zones)!, zone);
    const seed = eventOf(
      newEventComponent({
        uid: "sample",
        dtstamp: instant(NOW),
        start,
        end: finish,
        rule: { ...rule, count: 24 },
      }),
    );
    const span = rule.freq === "YEARLY" ? 101 * 366 : rule.freq === "MONTHLY" ? 1600 : 400;
    const found = expandSeries(
      seriesOf([seed], zones)[0]!,
      { startMs: ms(start) - day, endMs: ms(start) + span * day, viewerZone: zone },
      zones,
    );
    expect(found.occurrences).toHaveLength(24);
    const days = found.occurrences.map((o) => ({
      original: ms(o.start),
      start: ms(o.start),
      end: ms(o.end),
      summary: "Practice",
    }));
    const event: EventDraft = {
      start,
      end: finish,
      rule: {
        ...rule,
        count: end === "count" ? 24 : null,
        until: end === "until" ? instant(days[23]!.end) : null,
      },
      summary: "Practice",
      description: null,
      location: null,
      url: null,
      busy: true,
      private: false,
      organizer: null,
      attendees: [],
      alarms: [],
    };
    return { event, days };
  };
  return { draft, zone };
}
export async function runCell(cell: Cell, fixes: boolean) {
  const { draft, zone } = scriptDraft(cell);
  const b = await bench(cell.place, fixes);
  const { c, cal, writer } = b;
  let step = "create";
  try {
    const initial = draft(0);
    accepted(await writer.create(c, cal, { key: { hex: "1".repeat(32) }, event: initial.event }, signal));
    const check = async (days: typeof initial.days) => {
      const startMs = Math.min(...days.flatMap((d) => [d.start, d.original])) - hour;
      const endMs = Math.max(...days.map((d) => d.end)) + hour;
      const back = await read(b, startMs, endMs, cell.date === "trip" ? "Etc/UTC" : zone);
      expect(back.days.sort(), step).toEqual(days.map((d) => [d.original, d.start, d.end, d.summary]).sort());
      return back.upserts;
    };
    const target = (items: Item[], occurrence: EventTime | null = null): WriteTarget => {
      const first = items.find((i) => i.event.recurrenceId === null && i.event.summary === "Practice")!;
      const exception = items.find(
        (i) => i.event.recurrenceId && occurrence && ms(i.event.recurrenceId) === ms(occurrence),
      );
      return {
        id: first.id,
        version: first.version,
        text: first.text,
        recurringSeries: true,
        writeKey: { hex: (occurrence ? "4" : "3").repeat(32) },
        audience: { organizer: first.event.organizer?.email ?? null, guests: [] },
        occurrence,
        ...(exception
          ? { exception: { id: exception.id, version: exception.version, occurrence: occurrence! } }
          : {}),
      };
    };
    let items = await check(initial.days);
    step = "shift";
    const { event, days } = draft(1);
    accepted(
      await writer.change(
        c,
        cal,
        target(items),
        { start: event.start, end: event.end, rule: event.rule },
        signal,
      ),
    );
    items = await check(days);
    step = "edit";
    // Split at the reviewed override. Splitting another day with an unreviewed
    // change would correctly stop before the delete step.
    const edited = days[8]!;
    b.generate?.(target(items).id, edited.start, edited.end);
    const moved = cell.date.startsWith("fold")
      ? wallInstants(dates["fold-first"], zone, zones)[cell.date === "fold-first" ? 0 : 1]!
      : cell.date === "outside"
        ? days[0]!.start - 3 * day
        : edited.start + hour;
    const at = (t: number) => zoned(wallIn(t, zone, zones)!, zone);
    const change = cell.date.startsWith("fold")
      ? { start: instant(moved), end: instant(moved + hour / 2) }
      : { start: at(moved), end: at(moved + hour / 2) };
    accepted(await writer.change(c, cal, target(items, instant(edited.original)), change, signal));
    edited.start = moved;
    edited.end = moved + hour / 2;
    items = await check(days);
    step = "split";
    const cut = days[8]!;
    const from = target(items, instant(cut.original));
    const rule = { ...event.rule!, count: event.rule!.count === null ? null : 16 };
    const after = {
      ...event,
      start: at(cut.original),
      end: at(cut.original + hour / 2),
      rule,
      summary: "Later",
    };
    const then = {
      key: { hex: "2".repeat(32) },
      start: after.start,
      end: after.end,
      rule,
      change: { summary: after.summary },
      event: after,
    };
    const ending = await writer.endSeries(c, cal, from, { then, mayBeDone: false }, signal);
    accepted(ending);
    const saved = ending.ok && ending.items.find((i) => i.kind === "upsert" && i.id === from.id);
    if (!saved || saved.kind !== "upsert") throw new Error("No shortened master");
    step = "continue";
    accepted(
      await writer.continueSeries(
        c,
        cal,
        { ...then, from: { ...from, version: saved.version, text: saved.text }, requireExisting: true },
        signal,
      ),
    );
    edited.start = edited.original;
    edited.end = edited.start + hour / 2;
    for (const d of days.slice(8)) d.summary = after.summary;
    items = await check(days);
    step = "move";
    // Move a remaining day of the original series, then delete that exact copy.
    const selected = days[1]!;
    b.generate?.(target(items).id, selected.start, selected.end);
    selected.start += hour;
    selected.end += hour;
    accepted(
      await writer.change(
        c,
        cal,
        target(items, instant(selected.original)),
        { start: at(selected.start), end: at(selected.end) },
        signal,
      ),
    );
    items = await check(days);
    step = "delete";
    accepted(await writer.remove(c, cal, target(items, instant(selected.original)), signal));
    days.splice(1, 1);
    await check(days);
    step = "reread";
    await check(days);
    return "agrees";
  } catch (e) {
    if (e instanceof Refusal) return step + "/" + e.message;
    throw e;
  } finally {
    await b.close();
  }
}
