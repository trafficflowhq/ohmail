import { useCallback, useRef } from "react";
import type { ListEntryPosition } from "../host/device.js";
import { NONE } from "../host/contract.js";
import type { FrameHost, LayoutPlan, Route, RouteTarget } from "./contract.js";
import { HOME } from "./frame-address.js";
import { CALENDAR_HOME, isCalendarPlace } from "./product.js";
import { fragmentOf, routeOf } from "./route.js";

const LAST_MAIL_ROUTE = "ohmail:last-mail-route";
type MailListReturn = { fragment: string; position: ListEntryPosition };
type StoredMailRoute = { fragment: string; scope?: string; position?: ListEntryPosition };

function rememberMailView(scope: string | null, view: MailListReturn | null): void {
  if (!scope || !view) return;
  try {
    sessionStore()?.setItem(LAST_MAIL_ROUTE, JSON.stringify({ scope, ...view }));
  } catch {
    // The browser entry still carries its own position when session storage is unavailable.
  }
}

function readMailRoute(): StoredMailRoute | null {
  try {
    const raw = sessionStore()?.getItem(LAST_MAIL_ROUTE);
    if (!raw) return null;
    if (!raw.startsWith("{")) return { fragment: raw };
    const saved = JSON.parse(raw) as StoredMailRoute | null;
    return typeof saved?.fragment === "string" ? saved : null;
  } catch {
    return null;
  }
}

function rememberedMailView(scope: string | null, fragment: string): ListEntryPosition | undefined {
  const saved = readMailRoute();
  return scope && saved?.scope === scope && saved.fragment === fragment ? saved.position : undefined;
}

function sessionStore(): Storage | null {
  try {
    return (Reflect.get(globalThis, "sessionStorage") as Storage | undefined) ?? null;
  } catch {
    return null;
  }
}

function rememberedMail(home: Route): Route {
  const saved = readMailRoute();
  return saved ? routeOf(saved.fragment) : home;
}

export const calendarHome = (plan: LayoutPlan): Route => ({
  ...HOME,
  place: plan.device === "phone" ? "agenda" : CALENDAR_HOME,
});

/** Capture the departing entry and carry its viewport on an explicit return to Mail or from Search. */
export function useListReturn(host: FrameHost) {
  const { address } = host.device;
  const { scope } = host.session;
  const beforeSearch = useRef<MailListReturn | null>(null);
  return useCallback(
    (here: Route, next: Route, to: string): ListEntryPosition | undefined => {
      if (!address.listPosition || routeSpot(here) === routeSpot(next)) return;
      const position = address.listPosition.capture();
      if (position) address.listPosition.save(position);
      const departingOhbox =
        here.place === "ohbox" && position ? { fragment: address.read(), position } : null;
      if (isCalendarPlace(next.place) && !isCalendarPlace(here.place))
        rememberMailView(scope, departingOhbox);
      if (here.place === "ohbox" && next.place === "search") beforeSearch.current = departingOhbox;
      if (next.place !== "ohbox") return;
      if (isCalendarPlace(here.place)) return rememberedMailView(scope, to);
      const search = beforeSearch.current;
      beforeSearch.current = null;
      if (here.place === "search" && search?.fragment === to) return search.position;
    },
    [address, scope],
  );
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
