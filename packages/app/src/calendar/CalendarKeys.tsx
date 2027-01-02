import { flushSync } from "react-dom";
import { useKeyBindings, type KeyBinding } from "@ohmail/app-logic/keys";
import {
  addDays,
  dayOfIso,
  firstOfMonth,
  isoOfDay,
  monthOfDay,
  nowIn,
  readerZones,
  weekdayOfDay,
} from "@ohmail/app-logic/calendar";
import { isCalendarPlace, takesEvent } from "../frame/product.js";
import { useFrame } from "../frame/commands.js";
import { useFrameElement } from "../frame/FrameRoot.js";
import type { CalendarPlaceId, Route, RouteTarget } from "../frame/contract.js";
import { NONE } from "../host/index.js";
import { useText, type Text } from "../text/index.js";
import { useMonthViewport } from "../month/MonthRunScope.js";
import { copyKeys } from "./copy-keys.js";
import { calendarGridKeys } from "./use-grid-keys.js";
import { newEventKey, useNewEvent } from "./use-new-event.js";
import { calendarSearchWords, invitationWords } from "./use-agenda-panel.js";
import { useCalendarCheck } from "./check.js";
import { isView, shifted, VIEWS } from "./where.js";

export const CALENDAR_KEYS = {
  settings: "g ,",
  check: "p",
  search: "/",
  fromMail: "g f",
  invitations: "g i",
  today: "t",
  agenda: "g a",
  date: "g d",
  before: "[",
  after: "]",
} as const;

function calendarKey(chord: string, label: string, run: () => void): KeyBinding {
  return { chord, label, run, group: "navigate", place: "calendar" };
}

const teachCalendarKey = (binding: KeyBinding): KeyBinding => ({ ...binding, helpOnly: true });
const nothing = () => undefined;

/** Read cards leave navigation active while editors own their keys. */
export function fromCalendarReadCard(event: KeyboardEvent): boolean {
  const dialog = event.target instanceof HTMLElement ? event.target.closest('[role="dialog"]') : null;
  return dialog !== null && dialog.querySelector("input, textarea, select, [contenteditable]") === null;
}

export function invitationsRoute(route: Route): RouteTarget {
  // A typed search query survives the toggle: keep the search place and its words.
  const keeping = route.place === "calsearch" && (route.words.q ?? "").trim() !== "";
  return {
    place: keeping || isView(route.place) || route.place === "agenda" ? route.place : "week",
    sub: dayOfIso(route.sub) === null ? null : route.sub,
    open: takesEvent(route.place) ? route.open : null,
    words: {
      ...(keeping ? calendarSearchWords(route.words.q ?? "", false) : {}),
      ...(route.words.panel === "invitations" ? {} : { panel: "invitations" }),
      ...invitationWords(route),
    },
  };
}

export function calendarSearchRoute(route: Route): RouteTarget {
  // Search keeps the chosen day, so a switch back to Day lands on that day and not on today.
  return { place: "calsearch", sub: dayOfIso(route.sub) === null ? null : route.sub };
}

/** The day a press from the grid carries: the route's own when its month is shown, else a day of it. */
export function carriedFromGrid(month: string, sub: string | null, today: string): string | null {
  if (sub !== null && dayOfIso(sub) !== null && monthOfDay(sub) === month) return sub;
  return month === monthOfDay(today) ? null : firstOfMonth(month);
}

export function CalendarKeys({ zone }: { zone?: string } = {}) {
  const { commands, route, host } = useFrame();
  const frame = useFrameElement();
  const monthRun = useMonthViewport();
  const t = useText("calendar");
  const ts = useText("calsettings");
  const check = useCalendarCheck();
  const create = useNewEvent();
  const available =
    isCalendarPlace(route.place) &&
    host.wires.calendar !== NONE &&
    route.stage === null &&
    route.words.panel !== "new";
  const sub = dayOfIso(route.sub) === null ? null : route.sub;
  const outsideView = !takesEvent(route.place);
  const keys: KeyBinding[] = [
    ...copyKeys(t),
    calendarKey(CALENDAR_KEYS.settings, t("settings"), () => {
      if (route.place === "calsettings") commands.closeCalendarSettings();
      else commands.go({ place: "calsettings" });
    }),
    ...(check ? [calendarKey(CALENDAR_KEYS.check, ts("accounts.checkNow"), check.run)] : []),
    {
      ...calendarKey(CALENDAR_KEYS.search, t("search"), () => {
        // On search results the slash goes back to the field with its words selected, keeping them on screen.
        if (route.place === "calsearch" && route.open === null && route.words.panel === undefined) {
          const field = frame?.current?.querySelector<HTMLInputElement>("input.cal-sr-input");
          if (field) {
            field.focus({ preventScroll: true });
            field.setSelectionRange(0, field.value.length);
            return;
          }
        }
        const shown = route.place === "month" && monthRun !== null && zone !== undefined ? monthRun : null;
        const now = shown !== null && zone !== undefined ? nowIn(Date.now(), zone, readerZones()) : null;
        const search = calendarSearchRoute(
          shown !== null && now !== null && zone !== undefined
            ? { ...route, sub: carriedFromGrid(shown.month, route.sub, isoOfDay(now.day)) }
            : route,
        );
        // Commit the field before another key can go through the calendar shortcuts.
        flushSync(() => commands.go(search));
      }),
      when: route.open === null ? undefined : fromCalendarReadCard,
    },
    calendarKey(CALENDAR_KEYS.fromMail, t("fromMail"), () => commands.go({ place: "frommail" })),
    calendarKey(CALENDAR_KEYS.invitations, t("invitations"), () => commands.go(invitationsRoute(route))),
    ...(!available || outsideView
      ? VIEWS.map((view, i) =>
          calendarKey(String(i + 1), t(`view.${view}`), () => commands.go({ place: view, sub })),
        )
      : []),
  ];
  useKeyBindings(
    available
      ? keys
      : [
          ...keys,
          ...calendarHelp(t),
          ...calendarGridKeys(t),
          ...(create ? [newEventKey(t, create)] : []),
        ].map(teachCalendarKey),
    "global",
  );
  return null;
}

type Navigation = {
  enabled: boolean;
  eventOpen: boolean;
  place: CalendarPlaceId;
  anchor: string;
  dated: boolean;
  panelOn: boolean;
  views: readonly { value: CalendarPlaceId; label: string; shortcut: string }[];
  select: (view: CalendarPlaceId) => void;
  todayNow: () => void;
  agenda: () => void;
  openDate: () => void;
  step: (n: number) => void;
  toDate: (day: string | null) => void;
  selectDay: (day: string) => void;
  /** The week shows only weekdays: the day keys skip the hidden weekend columns. */
  weekdaysOnly?: boolean;
};

function navigationKeys(
  t: Text,
  {
    eventOpen,
    place,
    anchor,
    dated,
    panelOn,
    views,
    select,
    todayNow,
    agenda,
    openDate,
    step,
    toDate,
    selectDay,
    weekdaysOnly,
  }: Omit<Navigation, "enabled">,
): KeyBinding[] {
  const bind = (chord: string, label: string, run: () => void) => ({
    ...calendarKey(chord, label, run),
    when: eventOpen ? fromCalendarReadCard : undefined,
  });
  /** One day in a direction; with the weekend columns hidden, up to two weekend days step aside. */
  const dayStep = (direction: 1 | -1): string => {
    const next = shifted("day", anchor, direction, false);
    const skip = (day: string): string => {
      const when = dayOfIso(day);
      return when !== null && weekdayOfDay(when) >= 5 ? shifted("day", day, direction, false) : day;
    };
    if (next === anchor || !weekdaysOnly) return next;
    const after = skip(next);
    return after === next ? next : skip(after);
  };
  return [
    ...views.map(({ shortcut, label, value }) => bind(shortcut, label, () => select(value))),
    bind(CALENDAR_KEYS.today, t("today"), todayNow),
    bind(CALENDAR_KEYS.agenda, t("agenda"), agenda),
    ...(panelOn && !eventOpen ? [bind("Escape", t("closeAgenda"), agenda)] : []),
    ...(dated
      ? [
          bind(CALENDAR_KEYS.date, t("goToDate"), openDate),
          bind(CALENDAR_KEYS.before, t("before"), () => step(-1)),
          bind(CALENDAR_KEYS.after, t("after"), () => step(1)),
          bind("ArrowLeft", t("previousDay"), () => toDate(dayStep(-1))),
          bind("h", t("previousDay"), () => toDate(dayStep(-1))),
          bind("ArrowRight", t("nextDay"), () => toDate(dayStep(1))),
          bind("l", t("nextDay"), () => toDate(dayStep(1))),
          ...(place === "month" || place === "year"
            ? [
                bind("ArrowUp", t("previousWeek"), () => toDate(addDays(anchor, -7))),
                bind("ArrowDown", t("nextWeek"), () => toDate(addDays(anchor, 7))),
                ...(!eventOpen ? [bind("Enter", t("view.day"), () => selectDay(anchor))] : []),
              ]
            : []),
        ]
      : []),
  ];
}

function calendarHelp(t: Text): KeyBinding[] {
  return navigationKeys(t, {
    eventOpen: false,
    place: "month",
    anchor: "",
    dated: true,
    panelOn: true,
    views: [],
    select: nothing,
    todayNow: nothing,
    agenda: nothing,
    openDate: nothing,
    step: nothing,
    toDate: nothing,
    selectDay: nothing,
  });
}

export function useCalendarNavigationKeys({ enabled, ...navigation }: Navigation) {
  const t = useText("calendar");
  useKeyBindings(enabled ? navigationKeys(t, navigation) : [], "view");
}
