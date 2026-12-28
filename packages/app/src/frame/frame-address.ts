import { useLayoutEffect, useMemo, useState, useSyncExternalStore } from "react";
import { NONE } from "../host/contract.js";
import type { FrameHost, Route, WindowFacts } from "./contract.js";
import { layoutPlan } from "./layout-plan.js";
import { CALENDAR_HOME, MAIL_HOME, calendarOf, isCalendarPlace } from "./product.js";
import { fragmentOf, hasLetterTail, routeOf } from "./route.js";
import type { SecondaryWindow } from "./windows.js";

export const HOME: Route = { place: MAIL_HOME, sub: null, open: null, stage: null, words: {} };

export const noticePlaceAt = (host: FrameHost, fragment: string) => {
  const notice = host.features.calendar === NONE ? undefined : host.features.calendar.notice;
  return notice?.fragment === fragment ? notice.place : null;
};

/** Two words are the same question when every field beside the reference agrees, name by name. */
function sameWords(a: Route["words"], b: Route["words"]) {
  const fields = new Map(Object.entries(b).filter(([key]) => key !== "local"));
  const own = Object.entries(a).filter(([key]) => key !== "local");
  return own.length === fields.size && own.every(([key, value]) => fields.get(key) === value);
}

/** Only an opaque reference travels through history. Reload, a shared link or a new account
 * has no corresponding question. Filters can contain typed words too. */
function localSearches() {
  const questions = new Map<string, Route["words"]>();
  return {
    read(route: Route): Route {
      const local = route.words.local;
      if (!local) return route;
      const kept = questions.get(local);
      if (kept) return { ...route, words: kept };
      // A reload has no remembered question. The panel beside a calendar search stays, with the slot it was opened on.
      const { panel, draftDay, slot } = route.place === "calsearch" ? route.words : {};
      const beside = panel ? { panel, ...(draftDay ? { draftDay } : {}), ...(slot ? { slot } : {}) } : {};
      return { ...route, words: { local, q: "", ...beside } };
    },
    keep(here: Route, next: Route): Route {
      if (next.place !== "search" && next.place !== "calsearch") return next;
      const widening = (here.place === "trash" || here.place === "folder") && next.words.q;
      if (!widening && !here.words.local && !next.words.local) return next;
      if (next.words.local && questions.get(next.words.local) === next.words) return next;
      // One preview replacing another keeps the question the list opened with, by name, not by order.
      if (here.place === "search" && next.place === "search" && here.open !== null && next.open !== null) {
        const kept = questions.get(here.words.local ?? "");
        const same = next.words.local === undefined || next.words.local === here.words.local;
        if (kept !== undefined && same && sameWords(kept, next.words)) return { ...next, words: kept };
      }
      // Plain HTTP on a private network has getRandomValues but no randomUUID.
      const local =
        crypto.randomUUID?.() ??
        Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
          byte.toString(16).padStart(2, "0"),
        ).join("");

      const words = { ...next.words, local };
      questions.set(local, words);
      // Editing replaces history entries. Bound the lifetime of older questions in a long-lived tab.
      if (questions.size > 100) questions.delete(questions.keys().next().value!);
      return { ...next, words };
    },
  };
}

export function useFrameAddress(
  host: FrameHost,
  facts: WindowFacts,
  current: SecondaryWindow | null | undefined,
) {
  const address = host.device.address;
  const fragment = useSyncExternalStore(address.subscribe, address.read, address.read);
  const [searches] = useState(localSearches);
  const addressed = useMemo(() => searches.read(routeOf(fragment)), [fragment, searches]);
  const calendar = calendarOf(host);
  const calendarOnly = calendar !== null && host.capabilities.products === "calendar";
  const noticePlace = noticePlaceAt(host, fragment);
  const folded =
    calendar === null &&
    noticePlace === null &&
    (isCalendarPlace(addressed.place) || addressed.stage?.id === "calSetup");
  const route = useMemo((): Route => {
    if (current?.kind === "reader") return { ...HOME, open: current.id };
    if (current?.kind === "compose") return { ...HOME, place: "write" };
    if (calendarOnly && !isCalendarPlace(addressed.place)) {
      return { ...HOME, place: layoutPlan(facts).device === "phone" ? "agenda" : CALENDAR_HOME };
    }
    return folded ? HOME : addressed;
  }, [current, calendarOnly, folded, facts, addressed]);
  const places = host.features.places;
  const place = isCalendarPlace(route.place)
    ? (noticePlace ?? calendar?.places[route.place] ?? NONE)
    : places[route.place];
  const entry = place === NONE ? null : place;
  const lost = place === NONE && places.ohbox !== NONE;
  const detached = current?.kind === "reader" || current?.kind === "compose";
  /* Correct an unavailable or noncanonical place in place so Back does not lead there again. */
  useLayoutEffect(() => {
    if (detached || fragment === "" || fragment === "#") return;
    const canonical = fragmentOf(lost ? HOME : route);
    // Wide-only Settings has no reader, so its incoming letter tail may be preserved.
    if (route.place === "settings" && entry?.panes.kind === "wide" && hasLetterTail(fragment, canonical))
      return;
    if (canonical !== fragment && address.read() === fragment) address.write(canonical, "replace");
  }, [address, detached, entry, fragment, lost, route]);
  return { route, calendar, entry, searches };
}
