import { useMailPatterns } from "./patterns.js";
import { useMemo } from "react";
import {
  agendaDays,
  boundariesOf,
  dayNumberOf,
  dayOfIso,
  weekdayOfDay,
  type ZoneSource,
} from "@ohmail/app-logic/calendar";
import { useKeyBindings } from "@ohmail/app-logic/keys";
import { useFrame } from "../frame/commands.js";
import { findCalendarEvents } from "../calsearch/find.js";
import { asLetterSays } from "./later-letters.js";
import type { PaneProps } from "../frame/contract.js";
import { useText } from "../text/index.js";
import type { CalendarEventFace } from "./faces.js";
import type { Where } from "./where.js";

export function useEventBrowse({
  where,
  route,
  keysHere,
  zone,
  zones,
  events,
  panelOn,
  weekdaysOnly = false,
}: Pick<PaneProps, "route" | "keysHere"> & {
  where: Where | null;
  zone: string;
  zones: ZoneSource;
  events: readonly CalendarEventFace[];
  panelOn: boolean;
  weekdaysOnly?: boolean;
}) {
  const { commands } = useFrame();
  const t = useText("calendar");
  const agenda = panelOn || where?.place === "agenda";
  const patterns = useMailPatterns();
  const list = patterns && (agenda || where?.place === "calsearch");
  // The hits are searched once per version of the events and kept for the steps, as useFacesLater does.
  const today = where?.place === "calsearch" ? where.today : null;
  const query = route.words.q ?? "";
  const hitsInSearch = useMemo(() => {
    let result: ReturnType<typeof findCalendarEvents> | undefined;
    return () => {
      if (today === null) return [];
      return (result ??= findCalendarEvents(query, events.map(asLetterSays), today, zone, zones)).hits;
    };
  }, [query, events, today, zone, zones]);
  useCloseEvent(route, patterns);
  const openAgendaRow = (id: string, day: string) => {
    if (!where) return;
    if (route.open === id) return commands.event(null);
    const place = where.place === "year" ? "week" : where.place;
    where.agenda.keepAt(place, day);
    commands.go({ place, sub: day, open: id, words: route.words });
  };
  const walk = (n: number) => {
    if (!where) return;
    // Inside the search results the steps follow the hits, as Search opens them.
    if (list && !panelOn && where.place === "calsearch" && route.open !== null) {
      const hits = hitsInSearch();
      const index = hits.findIndex((hit) => hit.item.id === route.open);
      const next = index === -1 ? undefined : hits[index + n];
      if (next) commands.event(next.item.ref);
      return;
    }
    const rows = placedRows({ where, agenda, weekdaysOnly, events, zone, zones });
    const current = rows.findIndex(({ id }) => id === route.open);
    const first = agenda ? -1 : rows.findIndex(({ upcoming }) => upcoming);
    const start = first === -1 ? (n === 1 ? 0 : rows.length - 1) : Math.max(0, first + Math.min(0, n));
    const next = rows[current === -1 ? start : current + n];
    if (!next) return;
    if (panelOn) openAgendaRow(next.id, next.day);
    else
      commands.go({
        place: where.place,
        sub: agenda ? route.sub : next.day,
        open: next.id,
        words: route.words,
      });
  };
  const bind = (chord: string, label: string, direction: number) => ({
    chord,
    label,
    group: "navigate" as const,
    when: (event: KeyboardEvent) => {
      const dialog = event.target instanceof HTMLElement ? event.target.closest('[role="dialog"]') : null;
      // The open event takes focus. Its read card still lets the reader walk the list.
      return (
        dialog === null ||
        (route.open !== null && dialog.querySelector("input, textarea, select, [contenteditable]") === null)
      );
    },
    run: (event: KeyboardEvent) =>
      list && !route.open ? walkList(event, chord, direction) : walk(direction),
  });
  const available =
    keysHere &&
    where !== null &&
    (patterns || where.place !== "calsearch") &&
    route.words.panel !== "new" &&
    route.words.panel !== "invitations";
  const canEnter =
    route.open === null && (where?.place === "agenda" || where?.place === "day" || where?.place === "week");
  useKeyBindings(
    available
      ? [
          bind("j", t("nextEvent"), 1),
          bind("k", t("previousEvent"), -1),
          ...(list || where?.place === "agenda"
            ? [bind("ArrowDown", t("nextEvent"), 1), bind("ArrowUp", t("previousEvent"), -1)]
            : []),
        ]
      : [],
    "view",
  );
  // The timed grid's hour cursor gets Enter first.
  useKeyBindings(available && canEnter ? [bind("Enter", t("openEvent"), 1)] : [], "global");
  return openAgendaRow;
}

function useCloseEvent(route: PaneProps["route"], patterns: boolean) {
  const { commands } = useFrame();
  const t = useText("calendar");
  useKeyBindings(
    patterns && route.open && route.words.panel !== "new"
      ? [
          {
            chord: "Escape",
            group: "app",
            label: t("closeEvent"),
            inInput: true,
            when: (event) =>
              !(event.target instanceof Element && event.target.closest("[data-editing], [role=menu]")),
            run: () => commands.event(null),
          },
        ]
      : [],
    "overlay",
  );
}

/** The events placed on their days across the span, in order, with whether each is still upcoming. */
function placedRows({
  where,
  agenda,
  weekdaysOnly,
  events,
  zone,
  zones,
}: {
  where: Where;
  agenda: boolean;
  weekdaysOnly: boolean;
  events: readonly CalendarEventFace[];
  zone: string;
  zones: ZoneSource;
}) {
  const span = agenda ? where.agenda : where.span;
  const days = dayNumberOf(span.last)! - dayNumberOf(span.first)! + 1;
  const sorted = agendaDays({
    from: span.first,
    days,
    today: where.today,
    zone,
    zones,
    items: events,
    keyOf: (event) => event.id,
  }).days;
  const placed = new Map<string, { id: string; day: string; upcoming: boolean }>();
  // The wall fallback compares seconds of the day too, so a floating minute still in progress is not called ended.
  const nowSeconds = 60 * where.now.minutes + Math.floor((where.nowMs % 60_000) / 1000);
  for (const day of sorted) {
    if (day.day > span.last) break;
    if (weekdaysOnly && weekdayOfDay(dayOfIso(day.day)!) >= 5) continue;
    for (const row of day.rows) {
      // Today's own last day: the real moment decides, not the minutes of the day a zone shift moves.
      const here =
        day.day === where.anchor &&
        day.day === where.today &&
        !row.allDay &&
        row.lastDay === day.day &&
        (row.item.start.kind === "instant" || row.item.start.kind === "zoned") &&
        (row.item.end.kind === "instant" || row.item.end.kind === "zoned");
      const bounds = here ? boundariesOf(row.item, zone, zones) : null;
      const endSeconds =
        60 * (row.endMinute ?? row.startMinute ?? 0) +
        (row.item.end.kind === "floating" ? row.item.end.wall.second : 0);
      const finished = bounds === null ? endSeconds <= nowSeconds : bounds.last <= where.nowMs;
      const upcoming =
        day.day > where.anchor ||
        (day.day === where.anchor &&
          (day.day !== where.today || row.allDay || row.lastDay > day.day || !finished));
      const seen = placed.get(row.item.id);
      if (seen) {
        // A run started in the past is still running on a later day: that day stands, not the ended first one.
        if (!agenda && !seen.upcoming && upcoming)
          placed.set(row.item.id, { id: row.item.id, day: day.day, upcoming });
        continue;
      }
      placed.set(row.item.id, { id: row.item.id, day: day.day, upcoming });
    }
  }
  return [...placed.values()];
}

function walkList(event: KeyboardEvent, chord: string, n: number) {
  const page = event.view?.document ?? (event.target instanceof Node ? event.target.ownerDocument : null);
  if (!page) return;
  // Search hits beside the agenda panel are unrelated lists: the steps stay inside the one the focus is in.
  const focused = page.activeElement;
  const scope =
    focused?.closest("[data-agenda-panel]") ??
    (focused?.matches(".oh-erow[data-stop]") ? (focused.closest(".cal-body-view") ?? page) : page);
  const rows = Array.from(scope.querySelectorAll<HTMLElement>(".oh-erow[data-stop]"));
  if (chord === "Enter") return rows.find((row) => row.tabIndex === 0)?.click();
  const current = rows.findIndex((row) => row === page.activeElement);
  rows[current < 0 ? (n < 0 ? rows.length - 1 : 0) : current + n]?.focus();
}
