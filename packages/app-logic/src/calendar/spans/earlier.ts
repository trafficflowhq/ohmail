/**
 * THE WINDOW'S EDGE: where a view reaches days before the first one this device holds, it offers Load
 * earlier. The edge is the held window's own, never today: a view of days the device holds says nothing.
 * Where the host cannot read a span (`load: "none"`), it says so and offers no press.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { addDays, dayNumberOf, type DayId } from "./days.js";
import type { HeldEdge } from "./view.js";

/** How far back one press reads, at the least: four weeks before the edge. */
export const EARLIER_DAYS = 28;

/** The longest span one press asks for, in days. The server cuts a named calendar span to one year (`NAMED_CALENDAR_SPAN_MAX_MS`). */
const MAX_PRESS_DAYS = 366;

export type Earlier =
  | { readonly kind: "none" }
  | {
      readonly kind: "edge";
      /** The first day held. */
      readonly from: DayId;
      /** Null where this host cannot read earlier days. */
      readonly press: (() => void) | null;
      readonly busy: boolean;
      readonly failed: boolean;
    };

/**
 * The span one press reads: from just past the edge towards the view's side, out to the view's first day but never
 * further than the server will serve in one named span. Direction: `1` past the later edge, `-1` before the earlier.
 */
const pressSpan = (edge: DayId, viewFirst: DayId, direction: 1 | -1): { from: DayId; to: DayId } => {
  const edgeDay = dayNumberOf(edge);
  const viewDay = dayNumberOf(viewFirst);
  const days =
    edgeDay === null || viewDay === null
      ? EARLIER_DAYS
      : Math.min(Math.max((viewDay - edgeDay) * direction, EARLIER_DAYS), MAX_PRESS_DAYS);
  const near = addDays(edge, direction);
  const far = addDays(edge, direction * days);
  return { from: far < near ? far : near, to: far < near ? near : far };
};

/** The span one press reads back from the earlier edge: the day before the edge and up to the view's first day. */
export const earlierSpan = (edge: DayId, viewFirst: DayId): { from: DayId; to: DayId } =>
  pressSpan(edge, viewFirst, -1);

export function useEarlier(edge: HeldEdge, viewFirst: DayId, later = false): Earlier {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const earlier = later ? edge.later : edge.earlier;
  const { load } = edge;
  /** Bumped whenever a press loses its place: the inputs moved or this hook is gone. */
  const request = useRef(0);
  /** True while a load started by a press is still in flight; a second press then asks for nothing. */
  const inFlight = useRef(false);
  // The span a press would read now, as plain days: scrolling within it keeps the load, busy and the failure in place.
  const span =
    earlier === null || (!later && viewFirst >= earlier)
      ? null
      : pressSpan(earlier, viewFirst, later ? 1 : -1);
  const from = span?.from;
  const to = span?.to;
  // Only the direction, the edge and the span's two days reset busy and failed; a new callback identity does not.
  useEffect(() => {
    setBusy(false);
    setFailed(false);
    return () => {
      request.current += 1;
      inFlight.current = false;
    };
  }, [later, earlier, from, to]);
  const press = useCallback(() => {
    if (from === undefined || to === undefined || load === "none" || inFlight.current) return;
    inFlight.current = true;
    const mine = ++request.current;
    setBusy(true);
    setFailed(false);
    load({ from, to }).then(
      (ok) => {
        if (mine !== request.current) return;
        inFlight.current = false;
        setBusy(false);
        setFailed(!ok);
      },
      () => {
        if (mine !== request.current) return;
        inFlight.current = false;
        setBusy(false);
        setFailed(true);
      },
    );
  }, [from, to, load]);
  if (earlier === null || (!later && viewFirst >= earlier)) return { kind: "none" };
  return { kind: "edge", from: earlier, press: load === "none" ? null : press, busy, failed };
}
