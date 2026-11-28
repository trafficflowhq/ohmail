import { useSyncExternalStore } from "react";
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
import { useCalendarDraftSeed, useFrame, type CalendarDraftSeed } from "../frame/commands.js";
import { fragmentOf } from "../frame/route.js";
import { isCalendarPlace } from "../frame/product.js";
import { useText, useTimeZone, type Text } from "../text/index.js";
import { useMonthDraftRange } from "../month/MonthRunScope.js";
import { NONE } from "../host/index.js";

import { draftAgendaWord } from "./use-agenda-panel.js";

const noChanges = () => () => undefined;

export function useNewEvent(seed?: CalendarDraftSeed, accountsFallback = false) {
  const { host, route, commands } = useFrame();
  const draftSeed = useCalendarDraftSeed();
  const { run, saved, phoneDay } = useMonthDraftRange();
  const zone = useTimeZone();
  const port = host.wires.calendar;
  const canCreate = useSyncExternalStore(
    port === NONE ? noChanges : port.subscribe,
    () => {
      if (port === NONE) return false;
      const connections = host.engine.store.entries<CalendarConnectionRecord | null>("calendar_connection");
      return host.engine.store
        .entries<CalendarRecord | null>("calendar")
        .some(
          ({ entity: calendar }) =>
            calendar?.shown &&
            !viewOnlyOf(
              calendar,
              connections.find(({ entity }) => entity?.id === calendar.connectionId)?.entity ?? undefined,
            ),
        );
    },
    () => false,
  );
  if (!canCreate) {
    if (!accountsFallback || port === NONE) return null;
    return () => commands.go({ place: "calsettings" });
  }
  return (day?: string, from?: number | string, to?: number) => {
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
        ...draftAgendaWord(home.words),
        ...(draftDay && draftDay !== picked && { draftDay }),
        ...(typeof from === "string"
          ? { slot: `date-${from}` }
          : from !== undefined && to !== undefined && { slot: `${from}-${to}` }),
      },
    };
    if (draftSeed) draftSeed.current = seed ?? null;
    commands.go(target, { history: "open-dialog" });
    if (draftSeed && host.device.address.read() !== fragmentOf(target)) draftSeed.current = null;
  };
}

export function newEventKey(t: Text, create: NonNullable<ReturnType<typeof useNewEvent>>): KeyBinding {
  return { chord: "c", group: "navigate", place: "calendar", label: t("create.title"), run: () => create() };
}

export function useNewEventKey(create: ReturnType<typeof useNewEvent>, enabled: boolean) {
  const t = useText("calendar");
  useKeyBindings(create && enabled ? [newEventKey(t, create)] : [], "global");
}
