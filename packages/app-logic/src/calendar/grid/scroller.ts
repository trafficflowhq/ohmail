/**
 * THE HOURS' SCROLLER: how tall an hour is, where the hours stand when a span opens, and which minutes are in view.
 * The hours in view fill the sheet's height where they are fitted; the whole day is always there, a
 * scroll away. Only a new span, new hours or a newly opened event move the hours: the person's own scroll stands.
 */
import {
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
  type UIEvent,
} from "react";

const HOUR_LEAST = 28;

export interface HoursScroller {
  readonly ref: RefObject<HTMLDivElement | null>;
  readonly hourPx: number;
  /** The minutes of the day in view; `null` until a scroll or a measurement has been read. */
  readonly inView: { readonly from: number; readonly to: number } | null;
  readonly onScroll: (e: UIEvent<HTMLDivElement>) => void;
  /** Brings a block that is out of sight into view, from the edge it left by. */
  readonly show: (top: number, side: "above" | "below") => void;
  /** Keep the hours still when an event the person can already touch opens. */
  readonly keepOnOpen: (eventId: string) => void;
}

export interface HoursScrollerInput {
  /** The hours in view, in minutes of the day. */
  readonly hours: { readonly from: number; readonly to: number };
  /** An hour's height before the sheet has been measured, or its fixed height. */
  readonly hourDefault: number;
  /** Keep the hour height when the sheet has been measured. */
  readonly fixedHourHeight?: boolean;
  /** Fit the hours to the sheet including the space behind the dock. */
  readonly fitBehindDock?: boolean;
  readonly focusMinute?: number | null;
  /** The height of a line that stands over the hours' edge: a block brought into view stands clear of it. */
  readonly edgePx?: number;
  /** What the sheet's room depends on: measured again when it changes. */
  readonly room: unknown;
  /** The span's own name: a new one stands on the hours in view again. */
  readonly spanKey: string;
  /** The date is shown only while an edge drag is held. */
  readonly temporarySpan?: boolean;
  /** The open event's id, and its top in px of `hourPx` where it stands in the span (asked after the render). */
  readonly openId: string | null;
  readonly openTop: () => number | null;
  /** A letter opened its event, so keep it above the phone sheet. */
  readonly revealOpen?: boolean;
  /** What the view draws of these minutes beside the hours (asked as the hours scroll): it is drawn again when this changes. */
  readonly sight?: (view: { readonly from: number; readonly to: number }) => string;
}

/** An hour's height that fits `span` hours into `height` px. */
export const fitHour = (height: number, spanHours: number, least = HOUR_LEAST): number =>
  Math.max(least, Math.floor(height / Math.max(1, spanHours)));

function gridRoom(el: HTMLDivElement) {
  const css = getComputedStyle(el);
  const pixels = (name: string) => parseFloat(css.getPropertyValue(name)) || 0;
  const clearance = css.getPropertyValue("--cal-grid-foot").trim();
  // For a calculation, the kit's footer spacer exposes the resolved token in pixels.
  const foot =
    clearance && !clearance.endsWith("px")
      ? parseFloat(getComputedStyle(el, "::after").height) || 0
      : pixels("--cal-grid-foot");
  return {
    view: Math.max(0, el.clientHeight - foot),
    air: pixels("--cal-grid-air"),
    least: pixels("--cal-grid-hour-min") || HOUR_LEAST,
  };
}

/** Where the hours stand: on the open event when it lies outside the hours in view, else at their first hour. */
export function homeTop(o: {
  from: number;
  hourPx: number;
  viewPx: number;
  openTop: number | null;
  revealOpen?: boolean;
  rememberedTop?: number;
}): number {
  if (o.rememberedTop !== undefined) return o.rememberedTop;
  const home = (o.from * o.hourPx) / 60;
  const out =
    o.openTop !== null && (o.revealOpen || o.openTop < home || o.openTop > home + o.viewPx - o.hourPx);
  return out && o.openTop !== null ? Math.max(0, o.openTop - o.hourPx) : home;
}

/** Where the hours stand to show a block that was out of sight: clear of the line at the edge it left by. */
function clearTop(
  el: HTMLDivElement,
  top: number,
  side: "above" | "below",
  hourPx: number,
  edgePx: number,
): number {
  const room = side === "above" ? Math.max(hourPx / 2, edgePx) : gridRoom(el).view - hourPx - edgePx;
  return Math.max(0, top - room);
}

type PlacementState = {
  placedFor: RefObject<{ key: string; hourPx: number; pendingTop?: number } | null>;
  topMinute: RefObject<number | null>;
  heldTop: RefObject<number | undefined>;
  pressed: RefObject<string | null>;
};

/** Where the hours stand for a span, an open block or the person's own scroll: the hook's placement, moved out whole. */
function placeHours(
  el: HTMLDivElement,
  input: HoursScrollerInput,
  hourPx: number,
  key: string,
  state: PlacementState,
): void {
  const { placedFor, topMinute, heldTop, pressed } = state;
  if (input.temporarySpan) {
    heldTop.current ??= el.scrollTop;
    return;
  }
  const direct = input.openId !== null && input.openId === pressed.current && !input.revealOpen;
  const rememberedTop = direct ? el.scrollTop : heldTop.current;
  const placed = placedFor.current;
  let top: number | null = null;
  let pendingTop: number | undefined;
  if (rememberedTop === undefined && placed?.key === key) {
    pendingTop = placed.pendingTop;
    // An open block may not be measured yet; once it is, stand the hours on it once.
    if (pendingTop !== undefined) {
      if (el.scrollTop === pendingTop) top = input.openTop();
      else pendingTop = undefined;
    }
    if (top === null && placed.hourPx !== hourPx) {
      // Fitting a different row height keeps the time at the top of the same span.
      const minute = topMinute.current ?? (el.scrollTop / placed.hourPx) * 60;
      el.scrollTop = (minute * hourPx) / 60;
      if (pendingTop !== undefined) pendingTop = el.scrollTop;
    }
    if (top === null) {
      placedFor.current = { key, hourPx, pendingTop };
      return;
    }
  }
  const open = top !== null ? top : input.openTop();
  if (input.revealOpen && input.openId && open === null) return;
  placedFor.current = { key, hourPx };
  pressed.current = null;
  heldTop.current = undefined;
  el.scrollTop = homeTop({
    from: input.hours.from,
    hourPx,
    viewPx: gridRoom(el).view,
    openTop: open,
    revealOpen: input.revealOpen,
    rememberedTop,
  });
  topMinute.current = (el.scrollTop / hourPx) * 60;
  // A block still unmeasured keeps its home place pending, so a later measurement can move the hours once.
  if (input.openId !== null && open === null && rememberedTop === undefined)
    placedFor.current = { key, hourPx, pendingTop: el.scrollTop };
}

export function useHoursScroller(input: HoursScrollerInput): HoursScroller {
  const { hours, room, fitBehindDock, fixedHourHeight, hourDefault } = input;
  const ref = useRef<HTMLDivElement | null>(null);
  const [fittedHour, setFittedHour] = useState(hourDefault);
  const hourPx = fixedHourHeight ? hourDefault : fittedHour;
  // Where the hours stand is kept beside the drawing: they scroll on every frame, and few frames change what is drawn.
  const inView = useRef<{ from: number; to: number } | null>(null);
  const seen = useRef<string | null>(null);
  const [, draw] = useState(0);
  const spanHours = (hours.to - hours.from) / 60;

  useLayoutEffect(() => {
    const el = ref.current;
    if (el === null || fixedHourHeight) return;
    const measure = () => {
      const { view, air, least } = gridRoom(el);
      const height = fitBehindDock ? el.clientHeight : view;
      if (height > 0) setFittedHour(fitHour(height - 2 * air, spanHours, least));
    };
    measure();
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [room, spanHours, fitBehindDock, fixedHourHeight]);

  const placedFor = useRef<{ key: string; hourPx: number; pendingTop?: number } | null>(null);
  /* The minute at the top, as last placed or scrolled to. A shorter grid's offset is clamped by the browser before
     anything here reads it, so a new hour height is placed from this minute, never from the live offset. */
  const topMinute = useRef<number | null>(null);
  const heldTop = useRef<number | undefined>(undefined);
  const pressed = useRef<string | null>(null);
  const key = `${input.spanKey} ${hours.from} ${input.openId ?? ""}`;
  useLayoutEffect(() => {
    const el = ref.current;
    if (el !== null) placeHours(el, input, hourPx, key, { placedFor, topMinute, heldTop, pressed });
  });

  // A draw or another height can change the room the hours have; a scroll cannot.
  const roomOf = useRef<{ height: number; view: number } | null>(null);
  useLayoutEffect(() => {
    roomOf.current = null;
  });
  useFixedHourRoom(ref, hourPx, !!fixedHourHeight, room, inView, roomOf, input.focusMinute, draw);

  useLayoutEffect(() => {
    const el = ref.current;
    if (el === null || input.focusMinute == null) return;
    keepFocusInRoom(el, input.focusMinute, hourPx, gridRoom(el).view);
  }, [input.focusMinute, hourPx, hours.from, input.spanKey]);

  const onScroll = (e: UIEvent<HTMLDivElement>): void => {
    const el = e.currentTarget;
    const top = el.scrollTop;
    const height = el.clientHeight;
    if (roomOf.current?.height !== height) roomOf.current = { height, view: gridRoom(el).view };
    const view = { from: (top / hourPx) * 60, to: ((top + roomOf.current.view) / hourPx) * 60 };
    topMinute.current = view.from;
    const first = inView.current === null;
    inView.current = view;
    const sight = input.sight?.(view);
    if (!first && sight !== undefined && sight === seen.current) return;
    seen.current = sight ?? null;
    draw((n) => n + 1);
  };
  // What a draw has just shown is what the next scroll compares with: an event moved meanwhile changes it.
  useLayoutEffect(() => {
    if (inView.current !== null) seen.current = input.sight?.(inView.current) ?? null;
  });
  const show = (top: number, side: "above" | "below"): void => {
    const el = ref.current;
    if (el !== null) el.scrollTop = clearTop(el, top, side, hourPx, input.edgePx ?? 0);
  };
  return {
    ref,
    hourPx,
    inView: inView.current,
    onScroll,
    show,
    keepOnOpen: (id) => {
      pressed.current = id;
    },
  };
}

/* With a fixed hour height nothing measures the sheet into the hours, so a growth without a scroll would leave the
   hours below counted as out of sight. Read the room the same way a scroll does: once after the placement, and on
   every resize. Bounds that differ move the hours and ask for a draw; the scroll itself stands, except when a shorter
   sheet would push the focused hour out of sight. */
function useFixedHourRoom(
  el: RefObject<HTMLDivElement | null>,
  hourPx: number,
  fixed: boolean,
  room: unknown,
  inView: RefObject<{ from: number; to: number } | null>,
  roomOf: RefObject<{ height: number; view: number } | null>,
  focusMinute: number | null | undefined,
  draw: Dispatch<SetStateAction<number>>,
): void {
  useLayoutEffect(() => {
    const node = el.current;
    if (node === null || !fixed) return;
    const measure = () => {
      const view = gridRoom(node).view;
      if (view <= 0) return;
      const before = inView.current;
      if (
        focusMinute != null &&
        before !== null &&
        before.from <= focusMinute &&
        focusMinute + 60 <= before.to &&
        view < ((before.to - before.from) / 60) * hourPx
      ) {
        keepFocusInRoom(node, focusMinute, hourPx, view);
      }
      const next = { from: (node.scrollTop / hourPx) * 60, to: ((node.scrollTop + view) / hourPx) * 60 };
      if (inView.current !== null && inView.current.from === next.from && inView.current.to === next.to)
        return;
      if (inView.current !== null) roomOf.current = null;
      inView.current = next;
      draw((n) => n + 1);
    };
    measure();
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [el, hourPx, fixed, room, inView, roomOf, focusMinute, draw]);
}

/** If the focused hour does not stand in the room, scroll it into sight one hour down from its top, as far as the room allows. */
function keepFocusInRoom(el: HTMLDivElement, minute: number, hourPx: number, view: number): void {
  const top = (minute * hourPx) / 60;
  if (top < el.scrollTop || top + hourPx > el.scrollTop + view) {
    el.scrollTop = Math.max(0, top - Math.max(0, Math.min(hourPx, view - hourPx)));
  }
}
