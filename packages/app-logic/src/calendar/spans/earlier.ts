/**
 * THE WINDOW'S EDGE: where a view reaches days before the first one this device holds, it offers Load
 * earlier. The edge is the held window's own, never today: a view of days the device holds says nothing.
 * Where the host cannot read a span (`load: "none"`), it says so and offers no press.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { addDays, type DayId } from "./days.js";
import type { HeldEdge } from "./view.js";

/** How far back one press reads, at the least: four weeks before the edge. */
export const EARLIER_DAYS = 28;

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

/** The span one press reads: from the view's first day (or four weeks back, whichever is earlier) to the day before the edge. */
export const earlierSpan = (edge: DayId, viewFirst: DayId): { from: DayId; to: DayId } => {
  const back = addDays(edge, -EARLIER_DAYS);
  return { from: viewFirst < back ? viewFirst : back, to: addDays(edge, -1) };
};

export function useEarlier(edge: HeldEdge, viewFirst: DayId, later = false): Earlier {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const earlier = later ? edge.later : edge.earlier;
  const { load } = edge;
  /** Bumped whenever a press loses its place: the inputs moved or this hook is gone. */
  const request = useRef(0);
  /** True while a load started by a press is still in flight; a second press then asks for nothing. */
  const inFlight = useRef(false);
  // Only the direction, the edge and the view's first day reset busy and failed; a new callback identity does not.
  useEffect(() => {
    setBusy(false);
    setFailed(false);
    return () => {
      request.current += 1;
      inFlight.current = false;
    };
  }, [later, earlier, viewFirst]);
  const press = useCallback(() => {
    if (earlier === null || load === "none" || inFlight.current) return;
    inFlight.current = true;
    const mine = ++request.current;
    setBusy(true);
    setFailed(false);
    const end = addDays(earlier, EARLIER_DAYS);
    load(
      later
        ? { from: addDays(earlier, 1), to: viewFirst > end ? viewFirst : end }
        : earlierSpan(earlier, viewFirst),
    ).then(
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
  }, [earlier, load, viewFirst, later]);
  if (earlier === null || (!later && viewFirst >= earlier)) return { kind: "none" };
  return { kind: "edge", from: earlier, press: load === "none" ? null : press, busy, failed };
}
