import { useLayoutEffect, useMemo, useSyncExternalStore } from "react";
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

export function useFrameAddress(
  host: FrameHost,
  facts: WindowFacts,
  current: SecondaryWindow | null | undefined,
) {
  const address = host.device.address;
  const fragment = useSyncExternalStore(address.subscribe, address.read, address.read);
  const addressed = useMemo(() => routeOf(fragment), [fragment]);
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
  return { route, calendar, entry };
}
