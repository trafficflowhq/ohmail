import { useEffect, useRef, useSyncExternalStore } from "react";
import type { EngineMessage } from "@ohmail/wire";
import {
  firstOfMonth,
  isoOfDay,
  nowIn,
  readerZones,
  viewOnlyOf,
  type CalendarConnectionRecord,
  type CalendarRecord,
} from "@ohmail/app-logic/calendar";
import { useKeyBindings, type KeyBinding } from "@ohmail/app-logic/keys";
import { headerRecipients } from "@ohmail/app-logic/press/sender-screening";
import { useCalendarDraftSeed, useFrame, type CalendarDraftSeed } from "../frame/commands.js";
import { useOpenWindow, useWindowHost } from "../frame/windows.js";
import { fragmentOf } from "../frame/route.js";
import { isCalendarPlace } from "../frame/product.js";
import { useText, useTimeZone, type Text } from "../text/index.js";
import { useMonthDraftRange } from "../month/MonthRunScope.js";
import { useCalendarLoading } from "./CalendarFirstStep.js";
import { NONE } from "../host/index.js";

import { draftAgendaWord } from "./use-agenda-panel.js";

const noChanges = () => () => undefined;

export function useNewEvent(seed?: CalendarDraftSeed, accountsFallback = false, fromMessage?: string) {
  const { host, route, commands } = useFrame();
  const draftSeed = useCalendarDraftSeed();
  const detached = useWindowHost()?.current?.kind === "reader";
  const windows = useOpenWindow(true);
  const { run, saved, phoneDay } = useMonthDraftRange();
  const zone = useTimeZone();
  const port = host.wires.calendar;
  const canOpen = useSyncExternalStore(
    port === NONE ? noChanges : port.subscribe,
    () => {
      if (port === NONE) return false;
      const connections = host.engine.store.entries<CalendarConnectionRecord | null>("calendar_connection");
      if (accountsFallback && connections.some(({ entity }) => entity)) return true;
      return host.engine.store
        .entries<CalendarRecord | null>("calendar")
        .some(
          ({ entity: calendar }) =>
            calendar &&
            !viewOnlyOf(
              calendar,
              connections.find(({ entity }) => entity?.id === calendar.connectionId)?.entity ?? undefined,
            ),
        );
    },
    () => false,
  );
  const loading = useCalendarLoading();
  const keep = useRef<{ at: string; with: [string?, (number | string)?, number?] } | null>(null);
  const standing = [route.place, route.open, route.stage?.id, route.words?.panel].join(" ");
  const open = (day?: string, from?: number | string, to?: number) => {
    if (detached && fromMessage && windows) {
      void windows.open({ kind: "cal", id: fromMessage });
      return;
    }
    const here = isCalendarPlace(route.place) && route.place !== "calsettings" && route.place !== "frommail";
    const home = here ? route : commands.calendarDraftHome();
    const picked = home.sub ?? null;
    const month = run ?? (home.place === "month" && saved?.sub === picked ? saved.shown : null);
    const today = month && nowIn(Date.now(), zone, readerZones());
    const anchor = picked ?? (today && isoOfDay(today.day));
    const outside = month && (!anchor || anchor < month.visibleFirst || anchor > month.visibleLast);
    const startOfMonth = month && firstOfMonth(month.month);
    const draftDay =
      day ??
      phoneDay ??
      (outside && startOfMonth
        ? startOfMonth < month.visibleFirst
          ? month.visibleFirst
          : startOfMonth
        : undefined);
    const target = {
      place: home.place,
      sub: picked,
      open: null,
      stage: null,
      words: {
        ...(home.words?.q && { q: home.words.q }),
        panel: "new",
        ...(fromMessage && { letter: fromMessage }),
        ...draftAgendaWord(home.words),
        ...(draftDay && draftDay !== picked && { draftDay }),
        ...(typeof from === "string"
          ? { slot: `date-${from}` }
          : from !== undefined && to !== undefined && { slot: `${from}-${to}` }),
      },
    };
    if (draftSeed) draftSeed.current = seed ?? { guests: [] };
    commands.go(target, { history: "open-dialog" });
    if (draftSeed && host.device.address.read() !== fragmentOf(target)) draftSeed.current = null;
  };
  // A press made while the calendars are still being read waits for a calendar that can be written, or for the end of
  // the reading. Whoever goes elsewhere meanwhile takes the press back.
  useEffect(() => {
    const kept = keep.current;
    if (kept !== null && kept.at !== standing) keep.current = null;
    if (keep.current === null || (loading && !canOpen)) return;
    keep.current = null;
    if (canOpen) open(...kept!.with);
    else if (accountsFallback && port !== NONE) commands.go({ place: "calsettings" });
  });
  if (!canOpen) {
    if (port === NONE || !accountsFallback) return null;
    if (loading) {
      return (...given: [string?, (number | string)?, number?]) => {
        keep.current ??= { at: standing, with: given };
      };
    }
    return () => commands.go({ place: "calsettings" });
  }
  return open;
}

export function letterEventSeed(letter: EngineMessage, own: readonly string[]): CalendarDraftSeed {
  const seen = new Set(own.map((address) => address.toLowerCase()));
  const guests = [letter.from, ...headerRecipients(letter)].flatMap(({ address, name }) => {
    const key = address.trim().toLowerCase();
    if (!key.includes("@") || seen.has(key)) return [];
    seen.add(key);
    return [{ address: address.trim(), name: name ?? null }];
  });
  return { title: letter.subject, guests };
}

export function newEventKey(t: Text, create: NonNullable<ReturnType<typeof useNewEvent>>): KeyBinding {
  return { chord: "c", group: "navigate", place: "calendar", label: t("create.title"), run: () => create() };
}

export function useNewEventKey(create: ReturnType<typeof useNewEvent>, enabled: boolean) {
  const t = useText("calendar");
  useKeyBindings(create && enabled ? [newEventKey(t, create)] : [], "global");
}
