import { useMailPatterns } from "./patterns.js";
import { agendaDays, dayNumberOf, dayOfIso, weekdayOfDay, type ZoneSource } from "@ohmail/app-logic/calendar";
import { useKeyBindings } from "@ohmail/app-logic/keys";
import { useFrame } from "../frame/commands.js";
import { findCalendarEvents } from "../calsearch/find.js";
import { asLetterSays } from "./later-letters.js";
import type { FrameCommands, PaneProps } from "../frame/contract.js";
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
    if (list && !panelOn && where.place === "calsearch" && route.open !== null)
      return walkHits(n, route, where, events, zone, zones, commands);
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
    for (const day of sorted) {
      if (day.day > span.last) break;
      if (weekdaysOnly && weekdayOfDay(dayOfIso(day.day)!) >= 5) continue;
      for (const row of day.rows) {
        if (placed.has(row.item.id)) continue;
        const upcoming =
          day.day > where.anchor ||
          (day.day === where.anchor &&
            (day.day !== where.today ||
              row.allDay ||
              row.lastDay > day.day ||
              (row.endMinute ?? row.startMinute ?? 0) > where.now.minutes));
        placed.set(row.item.id, { id: row.item.id, day: day.day, upcoming });
      }
    }
    const rows = [...placed.values()];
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

function walkHits(
  n: number,
  route: PaneProps["route"],
  where: Where,
  events: readonly CalendarEventFace[],
  zone: string,
  zones: ZoneSource,
  commands: FrameCommands,
) {
  const { hits } = findCalendarEvents(
    route.words.q ?? "",
    events.map(asLetterSays),
    where.today,
    zone,
    zones,
  );
  const index = hits.findIndex((hit) => hit.item.id === route.open);
  const next = index === -1 ? undefined : hits[index + n];
  if (next) commands.event(next.item.ref);
}

function walkList(event: KeyboardEvent, chord: string, n: number) {
  const page = event.view?.document ?? (event.target instanceof Node ? event.target.ownerDocument : null);
  if (!page) return;
  const rows = Array.from(page.querySelectorAll<HTMLElement>(".oh-erow[data-stop]"));
  if (chord === "Enter") return rows.find((row) => row.tabIndex === 0)?.click();
  const current = rows.findIndex((row) => row === page.activeElement);
  rows[current < 0 ? (n < 0 ? rows.length - 1 : 0) : current + n]?.focus();
}
