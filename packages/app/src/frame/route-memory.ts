import { useCallback, useRef } from "react";
import { NONE } from "../host/contract.js";
import type { FrameHost, Route, RouteTarget } from "./contract.js";
import { CALENDAR_HOME, isCalendarPlace } from "./product.js";
import { fragmentOf, routeOf } from "./route.js";

const LAST_MAIL_ROUTE = "ohmail:last-mail-route";

function sessionStore(): Storage | null {
  try {
    return (Reflect.get(globalThis, "sessionStorage") as Storage | undefined) ?? null;
  } catch {
    return null;
  }
}

function rememberedMail(home: Route): Route {
  const storage = sessionStore();
  if (storage === null) return home;
  try {
    const raw = storage.getItem(LAST_MAIL_ROUTE);
    return raw === null ? home : routeOf(raw);
  } catch {
    return home;
  }
}

/** Where each product and each transient place returns while the frame lives. */
export function useRouteMemory(route: Route, home: Route) {
  const memory = useRef<{
    lastCalendar: Route | null;
    calendarView: Route | null;
    beforeCalendarSettings: Route | null;
    lastMail: Route;
    addressFrom: Route;
    searchFrom: Route;
  }>({
    lastCalendar: null,
    calendarView: null,
    beforeCalendarSettings: null,
    lastMail: rememberedMail(home),
    addressFrom: home,
    searchFrom: home,
  });
  if (route.stage !== null) return memory;

  const saved = memory.current;
  if (route.place !== "search") saved.searchFrom = route;
  if (isCalendarPlace(route.place)) {
    saved.lastCalendar = route;
    if (route.place !== "calsettings") saved.beforeCalendarSettings = route;
    if (route.place !== "calsettings" && route.place !== "frommail" && route.place !== "calsearch") {
      saved.calendarView = route;
    }
  } else {
    if (route.place === "address") {
      if (saved.lastMail.place !== "address") saved.addressFrom = saved.lastMail;
      else if (saved.lastMail.sub !== route.sub) saved.addressFrom = home;
    }
    saved.lastMail = route;
    try {
      sessionStore()?.setItem(LAST_MAIL_ROUTE, fragmentOf(route));
    } catch {
      // A private window or a full session store cannot keep the route. The frame still has its in-memory copy.
    }
  }
  return memory;
}

/** A place under its own word: what a kept letter is remembered by (a letter open under one tag is not another's). */
export const routeSpot = (at: Pick<Route, "place" | "sub">): string => `${at.place}/${at.sub ?? ""}`;

export function useKeptReader(route: Route, places: FrameHost["features"]["places"]) {
  const keeps = useCallback(
    (at: Route) => {
      if (isCalendarPlace(at.place)) return false;
      const place = places[at.place];
      return place !== NONE && place.panes.kind === "columns" && place.panes.keepsOpen === true;
    },
    [places],
  );
  const kept = useRef(new Map<string, Pick<Route, "open" | "wholeThread">>());
  if (keeps(route)) {
    if (route.open === null) kept.current.delete(routeSpot(route));
    else kept.current.set(routeSpot(route), { open: route.open, wholeThread: route.wholeThread });
  }
  return useCallback((at: Route) => (keeps(at) ? kept.current.get(routeSpot(at)) : undefined), [keeps]);
}

export function calendarDraftHomeOf({
  beforeCalendarSettings,
  calendarView,
}: ReturnType<typeof useRouteMemory>["current"]): RouteTarget {
  return beforeCalendarSettings?.place === "calsearch"
    ? beforeCalendarSettings
    : (calendarView ?? { place: CALENDAR_HOME });
}
