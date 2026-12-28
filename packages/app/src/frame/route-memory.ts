import { useCallback, useRef } from "react";
import type { ListEntryPosition } from "../host/device.js";
import { NONE } from "../host/contract.js";
import type { FrameHost, LayoutPlan, Route, RouteTarget } from "./contract.js";
import { HOME } from "./frame-address.js";
import { CALENDAR_HOME, isCalendarPlace, takesEvent } from "./product.js";
import { fragmentOf, routeOf } from "./route.js";

const LAST_MAIL_ROUTE = "ohmail:last-mail-route";
const OHBOX_RETURN = "ohmail:calendar-ohbox-scroll";

type MailListReturn = { fragment: string; position: ListEntryPosition };
type StoredMailRoute = { fragment: string; scope?: string; position?: ListEntryPosition };

/** The transient places whose Ohbox departure the return callback must hand back. */
const TRANSIENT_PLACES: ReadonlySet<Route["place"]> = new Set(["search", "screener", "address"]);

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

/** Capture the departing entry and carry its viewport on an explicit return to Ohbox. */
export function useListReturn(host: FrameHost) {
  const { address } = host.device;
  const { scope } = host.session;
  const beforeTransient = useRef<MailListReturn | null>(null);
  const beforeCalendar = useRef<MailListReturn | null>(null);
  return useCallback(
    (here: Route, next: Route, to: string): ListEntryPosition | undefined => {
      if (!address.listPosition || routeSpot(here) === routeSpot(next)) return;
      const position = address.listPosition.capture();
      if (position) address.listPosition.save(position);
      const departingOhbox =
        here.place === "ohbox" && position ? { fragment: address.read(), position } : null;
      if (isCalendarPlace(next.place) && !isCalendarPlace(here.place)) {
        beforeCalendar.current = departingOhbox;
        rememberMailView(scope, departingOhbox);
      }
      // A departure from Ohbox refreshes the memory: browser Back can revisit Ohbox without this callback.
      if (here.place === "ohbox")
        beforeTransient.current = TRANSIENT_PLACES.has(next.place) ? departingOhbox : null;
      if (next.place !== "ohbox") return;
      if (isCalendarPlace(here.place)) {
        const saved = beforeCalendar.current;
        beforeCalendar.current = null;
        return saved?.fragment === to ? saved.position : rememberedMailView(scope, to);
      }
      const saved = beforeTransient.current;
      beforeTransient.current = null;
      if (TRANSIENT_PLACES.has(here.place) && saved?.fragment === to) return saved.position;
    },
    [address, scope],
  );
}

export function keepOhboxForCalendar(fragment: string, scope: string, top: number): void {
  try {
    sessionStore()?.setItem(OHBOX_RETURN, JSON.stringify({ fragment, scope, top }));
  } catch {
    // The mounted frame still remembers the position.
  }
}

export function takeOhboxAfterCalendar(fragment: string, scope: string): number | null {
  try {
    const storage = sessionStore();
    const raw = storage?.getItem(OHBOX_RETURN);
    if (raw == null) return null;
    storage?.removeItem(OHBOX_RETURN);
    const saved = JSON.parse(raw) as { fragment: string; scope: string; top: number } | null;
    return saved?.fragment === fragment && saved.scope === scope && Number.isFinite(saved.top)
      ? saved.top
      : null;
  } catch {
    return null;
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
  // A calendar detour under an open mail search must not steal the search's return place.
  if (route.place !== "search" && !(isCalendarPlace(route.place) && saved.lastMail.place === "search"))
    saved.searchFrom = route;
  if (isCalendarPlace(route.place)) {
    saved.lastCalendar = route;
    if (route.place !== "calsettings") saved.beforeCalendarSettings = route;
    if (takesEvent(route.place) && route.place !== "calsearch") {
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

/** Where an event lands when it is opened from a place that shows no event: the last view that does. */
export function eventViewFrom(
  saved: Pick<ReturnType<typeof useRouteMemory>["current"], "lastCalendar" | "calendarView">,
  plan: LayoutPlan,
): Route {
  return saved.lastCalendar !== null && takesEvent(saved.lastCalendar.place)
    ? saved.lastCalendar
    : (saved.calendarView ?? calendarHome(plan));
}

/** A place under its own word: what a kept letter is remembered by (a letter open under one tag is not another's). */
export const routeSpot = (at: Pick<Route, "place" | "sub">): string => `${at.place}/${at.sub ?? ""}`;

/** A search's own words in the canonical form: a kept reader belongs to one search, not to the whole place. */
function searchWordsOf(at: Route): string | null {
  return at.place === "search" ? fragmentOf({ ...at, open: null }) : null;
}

export function useKeptReader(route: Route, places: FrameHost["features"]["places"]) {
  const keeps = useCallback(
    (at: Route) => {
      if (isCalendarPlace(at.place)) return false;
      const place = places[at.place];
      return place !== NONE && place.panes.kind === "columns" && place.panes.keepsOpen === true;
    },
    [places],
  );
  const kept = useRef(
    new Map<string, { reader: Pick<Route, "open" | "wholeThread">; search: string | null }>(),
  );
  if (keeps(route)) {
    if (route.open === null) kept.current.delete(routeSpot(route));
    else
      kept.current.set(routeSpot(route), {
        reader: { open: route.open, wholeThread: route.wholeThread },
        search: searchWordsOf(route),
      });
  }
  return useCallback(
    (at: Route) => {
      if (!keeps(at)) return undefined;
      const saved = kept.current.get(routeSpot(at));
      return saved && saved.search === searchWordsOf(at) ? saved.reader : undefined;
    },
    [keeps],
  );
}

export function calendarDraftHomeOf({
  beforeCalendarSettings,
  calendarView,
}: ReturnType<typeof useRouteMemory>["current"]): RouteTarget {
  return beforeCalendarSettings?.place === "calsearch"
    ? beforeCalendarSettings
    : (calendarView ?? { place: CALENDAR_HOME });
}
