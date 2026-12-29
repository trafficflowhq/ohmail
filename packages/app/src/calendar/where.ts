/**
 * WHERE THE CALENDAR'S BODY STANDS, AND WHAT IT DRAWS THERE: now and today on the reader's clock, the place's span and
 * the Agenda's, the account's settings, and the occurrences of a span as faces, worked out from the mirror on every
 * version and kept by nobody.
 */
import { useCalendarSwitched } from "./CalendarFirstStep.js";
import { useContext, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
  addDays,
  agendaFrom,
  dayOfIso,
  edgeOf,
  isoOfDay,
  monthOfDay,
  nowIn,
  occurrencesIn,
  shownAnswerOf,
  spanOfView,
  shiftMonth,
  firstOfMonth,
  dayNumberOf,
  yearOf,
  weekStartOf,
  type CalendarConnectionRecord,
  type CalendarPort,
  type CalendarRecord,
  type PlainDate,
  type SpanView,
  type ZoneSource,
} from "@ohmail/app-logic/calendar";
import { NONE } from "../host/index.js";
import { hoursInView } from "../calsettings/hours.js";
import { useCalendarDevice } from "../calsettings/device.js";
import { useCalendarSettings } from "../calsettings/settings-read.js";
import { useCalendarOwnAddresses } from "./own-addresses.js";
import { FrameContext, useFrame } from "../frame/commands.js";
import type { AnyPlaceId, CalendarPlaceId, Route } from "../frame/contract.js";
import { isCalendarPlace } from "../frame/product.js";
import { useTimeZone, useText } from "../text/index.js";
import { AGENDA_DAYS, AGENDA_MORE } from "../agenda/index.js";
import { useNow as useMinuteClock } from "../frame/minute-clock.js";
import { saveStatus, useSaveTimes } from "./save-status.js";
import { useMailPatterns, useSelectedChange } from "./patterns.js";
import { faceOf, type CalendarEventFace, type GuestMap } from "./faces.js";
import { useLaterLetters } from "./use-later-letters.js";
import { calendarTones } from "./tones.js";
import type { CalendarViewSettings } from "./view.js";

/** The views the head switches between, in its order. */
export const VIEWS = ["day", "week", "month", "year"] as const satisfies readonly SpanView[];
export type ViewId = (typeof VIEWS)[number];
export const isView = (place: AnyPlaceId): place is ViewId => (VIEWS as readonly string[]).includes(place);

/** The next visible span preserves a valid civil date at the end of February. */
export function shifted(place: CalendarPlaceId, anchor: string, n: number, oneDayWeek: boolean): string {
  let next: string;
  if (place === "month") {
    next = firstOfMonth(shiftMonth(monthOfDay(anchor), n));
  } else if (place === "year") {
    const year = Number(yearOf(anchor)) + n;
    if (year < 1 || year > 9999) return anchor;
    next = `${String(year).padStart(4, "0")}${anchor.slice(4)}`;
    if (next.endsWith("-02-29") && dayNumberOf(next) === null) next = `${next.slice(0, -2)}28`;
  } else {
    next = addDays(anchor, n * (place === "week" && !oneDayWeek ? 7 : 1));
  }
  return dayNumberOf(next) === null ? anchor : next;
}

/** Days Search looks ahead of today. */
const AHEAD_DAYS = 180;

export function useNow(active = true): number {
  const wake = useContext(FrameContext)?.api.host.signals?.wake;
  return useMinuteClock(active, wake === NONE ? undefined : wake);
}

/** The account's calendar settings, asked once per port; until they answer, the plain defaults. */
export function useSettings(port: CalendarPort | typeof NONE): CalendarViewSettings {
  const { said } = useCalendarSettings(port === NONE ? null : port, "none");
  const device = useCalendarDevice()?.settings;
  const weekStart = device?.weekStart ?? 0;
  const weekends = device?.weekends ?? true;
  return useMemo(
    () => ({
      ...(said === null ? {} : { newEventsCalendarId: said.newEventsCalendarId }),
      weekStart,
      weekends,
      weekNumbers: said?.weekNumbers ?? false,
      secondZone: said?.secondZone ?? null,
      hours: hoursInView(said),
    }),
    [said, weekStart, weekends],
  );
}

/** Calendar Search includes the mirrored past and the same upcoming span from either product. */
export function calendarSearchSpan(today: string, daysBack: number) {
  return { first: addDays(today, -daysBack), last: addDays(today, AHEAD_DAYS) };
}

/** The first and last day each place but the Agenda draws, around its anchor. */
function spanOf(
  place: CalendarPlaceId,
  anchor: string,
  today: string,
  weekStart: number,
  held: number,
): { first: string; last: string } {
  if (place === "calsearch") return calendarSearchSpan(today, held);
  if (place === "month") {
    const first = weekStartOf(`${monthOfDay(anchor)}-01`, weekStart);
    return { first, last: addDays(first, 41) };
  }
  return spanOfView(isView(place) ? place : "week", anchor, weekStart);
}

export interface Where {
  readonly place: CalendarPlaceId;
  readonly nowMs: number;
  readonly now: { readonly day: PlainDate; readonly minutes: number };
  readonly today: string;
  readonly anchorDay: PlainDate;
  readonly anchor: string;
  readonly span: Span;
  /** The Agenda's own days, as a place or beside the view: from its first day as far as it was scrolled. */
  readonly agenda: Span & {
    readonly days: number;
    readonly more: () => void;
    readonly keepAt: (place: CalendarPlaceId, day: string) => void;
  };
}

interface Span {
  readonly first: string;
  readonly last: string;
}

/**
 * Where the body stands: the place, now and today on the reader's clock, the anchor, the span the place draws and the
 * Agenda's. How far the Agenda reaches is a count of days, kept for its first day only.
 */
export function useWhere(
  port: CalendarPort,
  route: Route,
  settings: CalendarViewSettings,
  zone: string,
  zones: ZoneSource,
  panelOn = false,
): Where | null {
  const { plan } = useFrame();
  const nowMs = useNow();
  const [reach, setReach] = useState<{ first: string | null; days: number }>({
    first: null,
    days: AGENDA_DAYS,
  });
  const [heldAgenda, setHeldAgenda] = useState<{ first: string; place: CalendarPlaceId; day: string } | null>(
    null,
  );
  const place: CalendarPlaceId = isCalendarPlace(route.place) ? route.place : "week";
  const now = nowIn(nowMs, zone, zones);
  const currentDay = route.sub ?? (now && isoOfDay(now.day));
  const keepAgenda = panelOn && heldAgenda?.place === place && heldAgenda.day === currentDay;
  useEffect(() => {
    if (!keepAgenda) setHeldAgenda(null);
  }, [keepAgenda]);
  if (now === null) return null;
  const today = isoOfDay(now.day);
  const anchorDay = dayOfIso(route.sub) ?? now.day;
  const anchor = isoOfDay(anchorDay);
  const first = keepAgenda
    ? heldAgenda.first
    : place === "agenda"
      ? anchor
      : agendaFrom(spanOfView(isView(place) ? place : "week", anchor, settings.weekStart), today);
  const days = reach.first === first ? reach.days : AGENDA_DAYS;
  const agenda = {
    first,
    last: addDays(first, days - 1),
    days,
    more: () => setReach({ first, days: days + AGENDA_MORE }),
    keepAt: (destination: CalendarPlaceId, day: string) => setHeldAgenda({ first, place: destination, day }),
  };
  const phoneAgenda = plan.device === "phone";
  const span =
    place === "agenda"
      ? phoneAgenda
        ? { first: weekStartOf(firstOfMonth(monthOfDay(anchor)), settings.weekStart), last: agenda.last }
        : agenda
      : spanOf(place, anchor, today, settings.weekStart, port.held().window.daysBack);
  return { place, nowMs, now, today, anchorDay, anchor, span, agenda };
}

/** What the mirror holds on this version, read again whenever the port's version moves, and the faces' words. */
const silent = () => () => undefined;
const zero = () => 0;

export function useSources(port: CalendarPort | typeof NONE) {
  const { host } = useFrame();
  const words = useText("event");
  const mailWords = useText("calmail");
  const version = useSyncExternalStore(
    port === NONE ? silent : port.subscribe,
    port === NONE ? zero : port.version,
    port === NONE ? zero : port.version,
  );
  const preview = useMailPatterns();
  const switched = useCalendarSwitched() && !preview;
  const records = useMemo(() => {
    void version;
    if (port === NONE || switched)
      return {
        calendars: [],
        tones: calendarTones([]),
        connections: new Map<string, CalendarConnectionRecord>(),
        events: [],
      };
    const read = <T>(kind: string) =>
      host.engine.store
        .entries<T | null>(kind)
        .map((e) => e.entity)
        .filter((c): c is T => c !== null);
    const connections = new Map(
      read<CalendarConnectionRecord>("calendar_connection").map((c) => [c.id, c] as const),
    );
    const calendars = read<CalendarRecord>("calendar");
    return { calendars, tones: calendarTones(calendars), connections, events: port.events() };
  }, [host.engine, port, version, switched]);
  const accounts = useText("calsettings");
  const zone = useTimeZone();
  const selected = useSelectedChange();
  const visible = useSaveTimes(records.events, preview);
  const later = useLaterLetters(records.connections);
  const faceWords = useMemo(
    () => ({
      ...(preview && {
        selected,
        statusOf: (o: import("@ohmail/app-logic/calendar").ShownOccurrence, id: string) => {
          const stage = o.writes.stage;
          return stage
            ? saveStatus(
                stage,
                visible(id) || visible(o.record.id),
                records.connections.get(o.calendar.connectionId),
                o.calendar.name,
                words,
                accounts,
                zone,
              )
            : null;
        },
      }),
      later,
      busy: () => mailWords("busy"),
      waitingDevice: words("waiting.device"),
      waitingProvider: words("waiting.provider"),
      notSaved: words("notSaved"),
      replyUnconfirmed: words("replyUnconfirmed"),
    }),
    [words, mailWords, preview, selected, visible, later, records.connections, accounts, zone],
  );
  return useMemo(() => ({ ...records, faceWords, visible }), [records, faceWords, visible]);
}

/**
 * A span's occurrences as faces, worked out from the mirror on this version and kept by nobody: again whenever the
 * records or the span move. No span, nothing worked out. `useFacesLater` works them out when they are first asked for.
 */
export function useFacesLater(
  port: CalendarPort | typeof NONE,
  sources: ReturnType<typeof useSources>,
  span: Span | null,
  today: string | null,
  zone: string,
  zones: ZoneSource,
) {
  const own = useCalendarOwnAddresses();
  const showDeclined = useCalendarDevice()?.settings.showDeclined ?? true;
  const first = span?.first ?? null;
  const last = span?.last ?? null;
  const { events, calendars } = sources;
  const expand = useMemo(() => {
    /* The span and the port scope the cache too: a moved span or a new port works the occurrences out again. */
    void first;
    void last;
    void port;
    let made: ReturnType<typeof occurrencesIn> | null = null;
    return (query: Parameters<typeof occurrencesIn>[0]["query"]): ReturnType<typeof occurrencesIn> =>
      (made ??= occurrencesIn({ events, calendars, query, zone, zones }));
  }, [events, calendars, first, last, zone, zones, port]);
  return useMemo(() => {
    /* The zone reaches the occurrences through the lazy expand; kept here so a zone change rebuilds the faces. */
    void zone;
    void zones;
    const work = () => {
      const from = dayOfIso(first);
      const to = dayOfIso(last);
      const at = dayOfIso(today);
      if (port === NONE || from === null || to === null || at === null) return null;
      const occurrences = expand({ from, to });
      const guests: GuestMap = new Map();
      return {
        capped: occurrences.capped,
        hiddenBusy: occurrences.hiddenBusy,
        events: occurrences.shown
          .filter((o) => {
            if (showDeclined || shownAnswerOf(o.record) !== "declined") return true;
            const { replyUnconfirmed, refusal } = o.writes;
            return (
              replyUnconfirmed === true || refusal === "answer_unconfirmed" || refusal === "answer_unverified"
            );
          })
          .map((o): CalendarEventFace =>
            faceOf(
              o,
              sources.connections,
              sources.faceWords,
              sources.tones.get(o.calendar.id) ?? "neutral",
              own,
              !!port.holdProposal,
              guests,
            ),
          ),
        /* The held window moves with the version, as the records do. */
        edge: edgeOf({ from, to }, port.held(), at),
      };
    };
    let made: { readonly faces: ReturnType<typeof work> } | null = null;
    return () => (made ??= { faces: work() }).faces;
  }, [sources, expand, first, last, today, zone, zones, port, own, showDeclined]);
}

export function useFaces(...span: Parameters<typeof useFacesLater>) {
  const later = useFacesLater(...span);
  return useMemo(() => later(), [later]);
}
