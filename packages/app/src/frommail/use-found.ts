/**
 * FROM MAIL ON THIS VERSION: the suggestions the mirror holds, through the one gate, as rows; the calendar Add writes
 * into; and Add itself, one press each, said once our server has answered. Nothing is kept: an event added shows as
 * on the calendar as soon as the mirror holds it.
 */
import { useMemo, useRef, useState } from "react";
import { isoOfDay, nowIn, readerZones, type CalendarPort } from "@ohmail/app-logic/calendar";
import {
  addFound,
  foundCalendarsOf,
  foundOf,
  targetCalendarOf,
  type CalendarSuggestionRecord,
  type FoundRow,
} from "@ohmail/app-logic/calendar/found";
import { UNDO_MS } from "@ohmail/app-logic/press/undo-window";
import { useDayClock } from "@ohmail/app-logic/session/day-clock";
import { usePressWhereOn } from "../frame/room.js";
import { useFrame, useReport } from "../frame/commands.js";
import { NONE } from "../host/index.js";
import { useText, useTimeZone } from "../text/index.js";
import { useResultText } from "../text/use-result-text.js";
import { useCalendarDevice } from "../calsettings/device.js";
import { useCalendarSettings } from "../calsettings/settings-read.js";
import { calendarOwners } from "../calendar/calendar-owners.js";
import { useSources } from "../calendar/where.js";

export function useFound(port: CalendarPort | typeof NONE) {
  const { host } = useFrame();
  const sources = useSources(port);
  const { said } = useCalendarSettings(port === NONE ? null : port, "none");
  const preferred = said?.newEventsCalendarId ?? null;
  const device = useCalendarDevice()?.settings;
  const zone = useTimeZone();
  useDayClock(null, zone); // a wake only: the day-turn re-renders, the reads below stay fresh
  const zones = readerZones();
  const now = nowIn(Date.now(), zone, zones);
  const today = now === null ? null : isoOfDay(now.day);
  return useMemo(() => {
    if (port === NONE || today === null) return null;
    const suggestions = host.engine.store
      .entries<CalendarSuggestionRecord | null>("calendar_suggestion")
      .map((e) => e.entity)
      .filter(
        (s): s is CalendarSuggestionRecord =>
          s !== null &&
          (device === undefined ||
            (device.mailOffers &&
              !device.mailEvidenceOff.includes(s.evidence) &&
              !device.calendarMailboxesOff.includes(s.mailboxId))),
      );
    const rows = foundOf({
      suggestions,
      events: sources.events,
      calendars: sources.calendars,
      todayKey: today,
      zone,
      zones,
    });
    const target = targetCalendarOf(sources.calendars, sources.connections, preferred);
    const choices = foundCalendarsOf(sources.calendars, sources.connections);
    /* Where a calendar name repeats, the connection's label says which account will receive the pick. */
    const owners =
      choices.length < 2
        ? undefined
        : calendarOwners(choices, (connectionId) => sources.connections.get(connectionId)?.label);
    const toneOf = (id: string | null) => (id === null ? null : (sources.tones.get(id) ?? null));
    /* One lazy map for the whole calculation: the first linked row walks the events once, the rest look up. */
    let calendarOf: Map<string, string> | undefined;
    const onCalendar = (row: FoundRow) => {
      if (row.alreadyOn === null) return null;
      if (calendarOf === undefined) {
        calendarOf = new Map();
        for (const e of sources.events) {
          const record = e.record;
          if (!calendarOf.has(record.id)) calendarOf.set(record.id, record.calendarId);
        }
      }
      return calendarOf.get(row.alreadyOn.event) ?? null;
    };
    return {
      rows,
      pending: rows.filter((row) => row.alreadyOn === null).length,
      today,
      target,
      choices,
      owners,
      toneOf,
      onCalendar,
    };
  }, [host.engine, port, sources, preferred, today, zone, zones, device]);
}

/** The found events whose Add is out, one set a port, shared by the list and the open card. */
const OUT = new WeakMap<CalendarPort, Set<string>>();
function outOf(port: CalendarPort): Set<string> {
  const known = OUT.get(port);
  if (known) return known;
  const made = new Set<string>();
  OUT.set(port, made);
  return made;
}

/**
 * Add, for one row or several, one press after the other. Each row is read again from the newest
 * reading before its press: one gone, already on the calendar or being added by another Add is skipped. A refusal is
 * said by its word and stops the rest; what was taken is said once at the end; while a press is owed nothing is said.
 */
export function useAdd(port: CalendarPort, found: ReturnType<typeof useFound>) {
  const t = useResultText(useText("frommail"));
  const e = useResultText(useText("event"));
  const report = useReport();
  const [busy, setBusy] = useState(false);
  /* The newest reading, for the rows after the first press. */
  const latest = useRef(found);
  latest.current = found;
  const add = async (
    rows: readonly FoundRow[],
    destination: string | ((row: FoundRow, reading: NonNullable<typeof found>) => string | null),
  ) => {
    if (busy) return;
    setBusy(true);
    const out = outOf(port);
    let taken = 0;
    try {
      for (const row of rows) {
        const reading = latest.current;
        const now = reading?.rows.find((r) => r.id === row.id);
        if (!reading || !now || now.alreadyOn !== null || out.has(row.id)) continue;
        const calendarId = typeof destination === "string" ? destination : destination(now, reading);
        if (calendarId === null || !reading.choices.some(({ id }) => id === calendarId)) continue;
        out.add(row.id);
        let heard: Awaited<ReturnType<typeof addFound>>;
        try {
          heard = await addFound(port, now, calendarId);
        } catch {
          return void report(e.current("refusal.unknown"));
        } finally {
          out.delete(row.id);
        }
        /* The refusal is the last thing said: a count said after it would replace it. */
        if (heard.verdict?.kind === "refused")
          return void (heard.say !== null && report(e.current(heard.say)));
        if (heard.verdict?.kind === "taken") taken += 1;
      }
      if (taken > 1) report(t.current("addedMany", { count: taken }));
      else if (taken === 1) report(e.current("taken.create"));
    } finally {
      setBusy(false);
    }
  };
  return { add, busy };
}

export function useDismissFound(port: CalendarPort) {
  const t = useText("frommail");
  const mailWords = useText("ohbox");
  const report = useReport();
  const retryWords = useText("viewError");
  const press = usePressWhereOn();
  const pending = useRef(new Set<string>());
  const setDismissed = port.setSuggestionDismissed;
  if (!setDismissed || !press) return undefined;

  return async (id: string) => {
    if (pending.current.has(id)) return;
    const reservation = press.reserveUndo();
    if (!reservation) return;
    const { claim, signal, drop } = reservation;
    const toast = press.undoToast;
    const restore = async () => {
      if (signal.aborted) return;
      try {
        await setDismissed(id, false);
      } catch {
        if (signal.aborted) return;
        toast(t("restoreFailed"), {
          action: retryWords("tryAgain"),
          undo: true,
          actionUntilPressed: true,
          signal,
          onAction: () => void restore(),
        });
      }
    };
    pending.current.add(id);
    try {
      await setDismissed(id, true);
      if (!signal.aborted) {
        toast(t("dismissed"), {
          action: mailWords("undo"),
          undo: true,
          duration: UNDO_MS,
          claim,
          signal,
          onAction: () => void restore(),
        });
      }
    } catch {
      if (!signal.aborted) report(t("dismissFailed"));
    } finally {
      drop();
      pending.current.delete(id);
    }
  };
}
