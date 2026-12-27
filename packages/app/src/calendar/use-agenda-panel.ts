import { useContext } from "react";
import { CalendarPreferences } from "../calsettings/device.js";
import { UI_KEYS, usePersistedFlag } from "@ohmail/app-logic/storage/persisted-ui";
import { useFrame } from "../frame/commands.js";
import type { LayoutPlan, Route } from "../frame/contract.js";
import { useSignal } from "../frame/feeds.js";
import { isView } from "./where.js";

function agendaOpen(words: Route["words"]) {
  return words.panel === "agenda" || (words.panel === "new" && words.draftAgenda === "1");
}

export function draftAgendaWord(words: Route["words"] | undefined): Route["words"] {
  return words && agendaOpen(words) ? { draftAgenda: "1" } : {};
}

export function calendarViewWords(words: Route["words"]): Route["words"] {
  return { ...(words.q && { q: words.q }), ...(agendaOpen(words) && { panel: "agenda" }) };
}

export function calendarSearchWords(q: string, agenda: boolean): Route["words"] {
  return { ...(q && { q }), ...(agenda && { panel: "agenda" }) };
}

/** The unanswered invitation must survive both destinations, so the word rides along when it names the open letter. */
export function invitationWords(route: Route): Route["words"] {
  return route.place === "day" && route.words.invitation !== "" && route.words.invitation === route.open
    ? { invitation: route.words.invitation }
    : {};
}

export function useAgendaPanel(route: Route, plan: LayoutPlan) {
  const { commands, host } = useFrame();
  const { width, posture } = useSignal(host.device.window);
  const [local, store] = usePersistedFlag(UI_KEYS.dayAgendaClosed, false);
  const preferences = useContext(CalendarPreferences);
  const closed = Boolean(preferences?.values.dayAgendaClosed ?? local);
  const setClosed = agendaWriter(preferences, store);
  const compact = width < 1120;
  const wideDay = route.place === "day" && plan.device === "desktop" && !compact;
  const visible =
    plan.device !== "phone" &&
    route.place !== "agenda" &&
    (agendaOpen(route.words) || (wideDay && !closed && (!route.words.panel || route.words.panel === "new")));
  const toggle = () => {
    if (wideDay && visible !== closed) setClosed(visible);
    const search = route.place === "calsearch";
    commands.go({
      place: search ? "calsearch" : isView(route.place) ? route.place : "week",
      sub: route.sub,
      open: route.open,
      words: search
        ? calendarSearchWords(route.words.q ?? "", !visible)
        : {
            ...(visible ? {} : { panel: "agenda" }),
            ...invitationWords(route),
          },
    });
  };
  return { visible, compact: compact && posture === "flat", toggle };
}

export function agendaWriter(
  preferences: React.ContextType<typeof CalendarPreferences>,
  store: (value: boolean) => void,
) {
  const setClosed = (value: boolean) =>
    preferences
      ? preferences.change({ member: "dayAgendaClosed", mode: "edit", action: "set", value })
      : store(value);

  return setClosed;
}
