import { useState } from "react";
import { placeDays, weekdayOfDay, type ZoneSource } from "@ohmail/app-logic/calendar";
import { useKeyBindings, type KeyBinding } from "@ohmail/app-logic/keys";
import type { EventRef, Route } from "../frame/contract.js";
import { useText, type Text } from "../text/index.js";
import type { CalendarEventFace } from "./faces.js";
import type { Where } from "./where.js";

export function useGridKeys({
  where,
  events,
  route,
  keysHere,
  zone,
  zones,
  open,
  create,
  weekdaysOnly = false,
}: {
  where: Where | null;
  events: readonly CalendarEventFace[];
  route: Route;
  keysHere: boolean;
  zone: string;
  zones: ZoneSource;
  open: (event: EventRef) => void;
  create: ((day: string, from: number, to: number) => void) | null;
  weekdaysOnly?: boolean;
}): number | null {
  const t = useText("calendar");
  const [picked, setPicked] = useState<{ span: string; minute: number } | null>(null);
  const span = `${where?.place ?? ""}/${where?.anchor ?? ""}`;
  // A pick belongs to one place and day; a change of either drops it now, so returning never rearms the old hour.
  if (picked !== null && picked.span !== span) setPicked(null);
  const minute = picked?.span === span ? picked.minute : null;
  // A week with weekend columns hidden has none on a Saturday or Sunday, so the hour keys have nowhere to stand.
  const grid =
    where?.place === "day" ||
    (where?.place === "week" && (!weekdaysOnly || weekdayOfDay(where.anchorDay) < 5));
  const first = where?.anchor === where?.today ? Math.floor((where?.now.minutes ?? 0) / 60) * 60 : 9 * 60;
  const move = (n: number) =>
    setPicked({ span, minute: minute === null ? first : Math.max(0, Math.min(23 * 60, minute + n)) });
  const hit = () => {
    if (minute === null || where === null || events.length === 0) return undefined;
    // The same placement the view draws with: clips overnight events, orders equal starts longest first.
    const segments = placeDays(events, [where.anchorDay], zone, zones, "second").timed[0]!;
    return segments.find((s) => s.from < minute + 60 && (s.from === s.to ? s.from >= minute : s.to > minute))
      ?.item;
  };
  const available =
    grid &&
    keysHere &&
    route.open === null &&
    route.words.panel !== "new" &&
    route.words.panel !== "invitations";
  const event = available ? hit() : undefined;
  const choice =
    minute === null
      ? undefined
      : ({
          clear: () => setPicked(null),
          word: event ? "openEvent" : "create.title",
          enter: () => {
            if (event) open(event.ref);
            else if (where) create?.(where.anchor, minute, minute + 60);
            setPicked(null);
          },
        } as const);
  useKeyBindings(available ? gridKeys(t, move, choice) : [], "view");
  return available ? minute : null;
}

function gridKeys(
  t: Text,
  move: (minutes: number) => void,
  choice?: { word: "openEvent" | "create.title"; clear: () => void; enter: () => void },
): KeyBinding[] {
  const bind = (chord: string, label: string, run: () => void): KeyBinding => ({
    chord,
    group: "navigate",
    place: "calendar",
    label,
    run,
  });
  return [
    bind("ArrowUp", t("previousHour"), () => move(-60)),
    bind("ArrowDown", t("nextHour"), () => move(60)),
    ...(choice
      ? [
          bind("Escape", t("clearHour"), choice.clear),
          {
            ...bind("Enter", t(choice.word), choice.enter),
            when: (event: KeyboardEvent) =>
              !(event.target instanceof HTMLElement && event.target.closest("button, a")),
          },
        ]
      : []),
  ];
}

export function calendarGridKeys(t: Text): KeyBinding[] {
  const nothing = () => undefined;
  return gridKeys(t, nothing, { word: "openEvent", clear: nothing, enter: nothing });
}
