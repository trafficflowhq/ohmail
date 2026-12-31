/**
 * THE CALENDAR'S RECORD, FROM THE PAGE'S SIDE: the one way the page hands native the coming days, for the phone's
 * alerts and the calendar app's widget. Whatever builds the record (the days, the month, the alerts this device
 * rings) hands it here; it is read closed by the contract's own reader and only that copy crosses, as the act
 * `calendar.snapshot`. Native reads it closed again and keeps it for this page's pairing alone.
 *
 * It answers what native did, as a closed word; a record that does not read, or a refusal on the way, is `refused`.
 * It never throws.
 */
import { calendarSnapshotOf, readerZones } from "@ohmail/app-logic/calendar/alerts";
import type { CalendarConnectionRecord, CalendarEventRecord, CalendarRecord } from "@ohmail/wire";
import { isoOfDay, nowIn, occurrencesIn, shownAnswerOf, verifiedCallLink } from "@ohmail/app-logic/calendar";
import { startMsOf } from "@ohmail/app-logic/calendar/alerts";
import { calendarWidgetSelection, readWidgetTarget } from "../../src/calendar/opened";
import type { CalendarKept } from "../../src/shell/bridge-kinds";
import type { Bridge } from "./bridge";
import { readCalendarSnapshot, type CalendarNoticeChoices, type CalendarSnapshot, type MirrorStore } from "./engine-package";

export type CalendarHanded = CalendarKept | "refused";

export function calendarRecordSender(
  bridge: Pick<Bridge, "request">,
): (record: CalendarSnapshot, publication?: string) => Promise<CalendarHanded> {
  return async (record, publication) => {
    const copy = readCalendarSnapshot(record);
    if (copy === null) return "refused";
    try {
      const answer = await bridge.request("act", { act: "calendar.snapshot", snapshot: copy, ...(publication ? { publication } : {}) });
      return answer.calendar ?? "refused";
    } catch {
      return "refused";
    }
  };
}

export function calendarRecordClearer(bridge: Pick<Bridge, "request">) {
  return async (publication: string): Promise<CalendarHanded> => {
    try {
      return (await bridge.request("act", { act: "calendar.clear", publication })).calendar ?? "refused";
    } catch {
      return "refused";
    }
  };
}

type CalendarRows = Pick<MirrorStore, "entries">;
const calendarEvents = (store: CalendarRows | null) =>
  store?.entries<CalendarEventRecord | null>("calendar_event").flatMap(({ entity }) =>
    entity === null ? [] : [{ record: entity, waiting: null, refusal: null, refusedWriteId: null }],
  ) ?? [];
const calendarRows = (store: CalendarRows | null) =>
  store?.entries<CalendarRecord | null>("calendar").flatMap(({ entity }) => entity ?? []) ?? [];

function widgetOccurrence(store: CalendarRows, zone: string, raw: unknown) {
  const target = readWidgetTarget(raw);
  if (!target?.event) return null;
  const zones = readerZones();
  const day = nowIn(target.startMs, zone, zones)?.day;
  if (!day) return null;
  const { shown } = occurrencesIn({
    events: calendarEvents(store), calendars: calendarRows(store), zone, zones, query: { from: day, to: day },
  });
  const hit = shown.find((item) => item.record.id === target.event && item.calendar.access !== "busy" &&
    !item.record.private && item.record.status !== "cancelled" && shownAnswerOf(item.record) !== "declined" &&
    startMsOf(item.occurrence.start, zone, zones) === target.startMs);
  return hit ?? null;
}

function widgetFragment(hit: ReturnType<typeof widgetOccurrence>): string | null {
  if (!hit) return null;
  const event = hit.key === null ? hit.record.id : (hit.series?.id ?? hit.record.id) + "@" + hit.key;
  return `#/cal/day/${hit.day}/e/${encodeURIComponent(event)}`;
}

export function widgetEventFragment(store: CalendarRows, zone: string, raw: unknown): string | null {
  return widgetFragment(widgetOccurrence(store, zone, raw));
}

/** Native admits the route. The fresh mirror decides whether the occurrence can still open. */
export async function followWidget(
  generation: string,
  resolve: (generation: string) => Promise<unknown>,
  refresh: () => Promise<void>,
  store: CalendarRows,
  zone: string,
  navigate: (fragment: string) => void,
  join?: (href: string) => void,
  current: () => boolean = () => true,
) {
  if (!calendarWidgetSelection(generation)) return;
  try {
    if (readWidgetTarget(await resolve(generation)) === null) return;
    await refresh();
    const target = readWidgetTarget(await resolve(generation));
    // A queued tap during the refresh supersedes this one: it loses, silently.
    if (!target || !current()) return;
    const action = generation.split("/")[1];
    if (action?.startsWith("j")) {
      const hit = widgetOccurrence(store, zone, target);
      // No join for an all-day event, or one with no stated end and no length.
      if (!hit || hit.occurrence.start.kind === "date") return;
      if (hit.record.end === null && hit.record.duration === null) return;
      const href = verifiedCallLink(hit.record.callLink);
      const end = startMsOf(hit.occurrence.end, zone, readerZones());
      const now = Date.now();
      if (href && end !== null && now >= target.startMs - 600_000 && now <= end) join?.(href);
      return;
    }
    const hit = widgetOccurrence(store, zone, target);
    if (action === "e") {
      const end = hit ? startMsOf(hit.occurrence.end, zone, readerZones()) : null;
      if ((end ?? target.startMs) < Date.now()) return;
    }
    const fragment = widgetFragment(hit);
    if (fragment !== null) navigate(fragment);
    else if (action === "r") {
      const day = nowIn(target.startMs, zone, readerZones())?.day;
      if (day) navigate(`#/cal/day/${isoOfDay(day)}`);
    }
  } catch {
    // A failed or refused refresh leaves the route untouched.
  }
}

/** Build from the account-scoped phone mirror. An unavailable account publishes empty days. */
export function snapshotFromMirror(
  store: Pick<MirrorStore, "entries"> | null,
  scope: string,
  zone: string,
  choices: CalendarNoticeChoices,
  nowMs = Date.now(),
): CalendarSnapshot | null {
  try {
    const events = calendarEvents(store);
    const calendars = calendarRows(store);
    const ownAddresses = store?.entries<{ address?: string } | null>("mailbox").flatMap(({ entity }) =>
      typeof entity?.address === "string" ? [entity.address] : [],
    ) ?? [];
    const connections = new Map<string, CalendarConnectionRecord>();
    for (const { entity } of store?.entries<CalendarConnectionRecord | null>("calendar_connection") ?? []) {
      if (entity !== null) connections.set(entity.id, entity);
    }
    return calendarSnapshotOf({
      scope, zone, nowMs, events, calendars, ownAddresses, connections, zones: readerZones(),
      acts: [], alertsOn: choices.cal_alert, showTitles: false,
      widgetTitles: false, widgetPresentation: { titles: choices.widgetTitles },
      summaryOn: false, summaryAt: choices.summaryAt,
    });
  } catch {
    return null;
  }
}

/** Clear before replacement. A later clear invalidates any earlier write in flight. */
export function calendarPublisher(
  send: ReturnType<typeof calendarRecordSender>,
  clear: ReturnType<typeof calendarRecordClearer>,
) {
  let installed: string | undefined;
  let requested: string | undefined;
  let revision = 0;
  let pending: Promise<void> | undefined;
  const publish = (record: CalendarSnapshot | null): Promise<void> => {
    const key = JSON.stringify(record === null ? null : { ...record, writtenAt: 0 });
    if (key === requested || (requested === undefined && key === installed)) return pending ?? Promise.resolve();
    const current = ++revision;
    const publication = crypto.randomUUID();
    requested = key;
    installed = undefined;
    pending = (async () => {
      const cleared = await clear(publication);
      if (current !== revision || cleared !== "kept") return;
      const answer = record === null ? "kept" : await send(record, publication);
      if (current === revision && answer === "kept") installed = key;
    })().finally(() => {
      if (current !== revision) return;
      requested = undefined;
      pending = undefined;
    });
    return pending;
  };
  return Object.assign(publish, {
    async afterPublication(open: () => void | Promise<void>) {
      // A previously drawn tile can arrive after clear made its route temporarily unavailable.
      while (pending) await pending.catch(() => {});
      await open();
    },
  });
}
