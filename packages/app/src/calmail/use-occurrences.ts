/**
 * THE CALENDAR'S OCCURRENCES OVER A FEW DAYS FROM TODAY, as mail's places read them: from the calendar's port on every
 * version, on the reader's clock, kept by nobody. Null where this host has no calendar or its zone is not known.
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
  addDays,
  dayOfIso,
  isoOfDay,
  nowIn,
  occurrencesIn,
  readerZones,
  type CalendarRecord,
  type ShownOccurrence,
} from "@ohmail/app-logic/calendar";
import type { ReaderNow } from "@ohmail/app-logic/calendar/beside";
import { useFrame } from "../frame/commands.js";
import { NONE, type WakeSignal } from "../host/index.js";
import { useTimeZone } from "../text/index.js";

const MINUTE_MS = 60_000;
const still = () => () => undefined;
const zero = () => 0;

function useMinute(wake?: WakeSignal | typeof NONE): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), MINUTE_MS);
    return () => clearInterval(tick);
  }, []);
  /* A foreground wake after days away reads the clock at once: without it a suspended interval leaves
     an old day and minute on screen until the next minute's tick. A push says nothing about the time. */
  useEffect(() => {
    if (wake === undefined || wake === NONE) return;
    return wake.subscribe((why) => {
      if (why === "foreground") setNow(Date.now());
    });
  }, [wake]);
  return now;
}

export interface Around {
  readonly now: ReaderNow;
  readonly shown: readonly ShownOccurrence[];
}

/** Today and the `days` after it. */
export function useOccurrencesAhead(days: number): Around | null {
  const { host } = useFrame();
  const port = host.wires.calendar === NONE ? null : host.wires.calendar;
  const version = useSyncExternalStore(
    port?.subscribe ?? still,
    port?.version ?? zero,
    port?.version ?? zero,
  );
  const zone = useTimeZone();
  const nowMs = useMinute(host.signals?.wake);
  const zones = readerZones();
  const at = nowIn(nowMs, zone, zones);
  const day = at === null ? null : isoOfDay(at.day);
  /* The list is worked out by the day, not by the minute: a passing minute moves `now` but leaves the span,
     the zone and the port's version as they were, and the occurrences stand. */
  const shown = useMemo(() => {
    void version;
    if (port === null || day === null) return null;
    const calendars = host.engine.store
      .entries<CalendarRecord | null>("calendar")
      .map((e) => e.entity)
      .filter((c): c is CalendarRecord => c !== null);
    return occurrencesIn({
      events: port.events(),
      calendars,
      query: { from: dayOfIso(day)!, to: dayOfIso(addDays(day, days))! },
      zone,
      zones,
    }).shown;
  }, [host.engine, port, version, zone, zones, day, days]);
  const minute = at?.minutes ?? null;
  return useMemo(
    () =>
      shown === null || day === null || minute === null ? null : { now: { day, minute, zone, zones }, shown },
    [shown, day, minute, zone, zones],
  );
}
