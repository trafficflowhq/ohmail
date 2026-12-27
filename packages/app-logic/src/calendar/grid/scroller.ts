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

/** Measures the sheet and reads the bounds the way a scroll does. A fitted grid whose hour height changed sets the
    new height and returns, so placement runs at the new scale before the bounds are read; otherwise only bounds that
    differ move the hours and ask for a draw. */
function measureGrid(
  node: HTMLDivElement,
  o: {
    hourPx: number;
    fixedHourHeight: boolean | undefined;
    fitBehindDock: boolean | undefined;
    spanHours: number;
    setFittedHour: Dispatch<SetStateAction<number>>;
    inView: RefObject<{ from: number; to: number } | null>;
    roomOf: RefObject<{ height: number; view: number } | null>;
    draw: Dispatch<SetStateAction<number>>;
  },
): void {
  const { view, air, least } = gridRoom(node);
  if (!o.fixedHourHeight) {
    const height = o.fitBehindDock ? node.clientHeight : view;
    const fitted = height > 0 ? fitHour(height - 2 * air, o.spanHours, least) : null;
    if (fitted !== null && fitted !== o.hourPx) {
      o.setFittedHour(fitted);
      return;
    }
  }
  if (view <= 0) return;
  const next = { from: (node.scrollTop / o.hourPx) * 60, to: ((node.scrollTop + view) / o.hourPx) * 60 };
  if (o.inView.current?.from === next.from && o.inView.current?.to === next.to) return;
  if (o.inView.current !== null) o.roomOf.current = null;
  o.inView.current = next;
  o.draw((n) => n + 1);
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

  const placedFor = useRef<{ key: string; hourPx: number } | null>(null);
  /* The minute at the top, as last placed or scrolled to. A shorter grid's offset is clamped by the browser before
     anything here reads it, so a new hour height is placed from this minute, never from the live offset. */
  const topMinute = useRef<number | null>(null);
  const heldTop = useRef<number | undefined>(undefined);
  const pressed = useRef<string | null>(null);
  const key = `${input.spanKey} ${hours.from} ${input.openId ?? ""}`;
  const openTop = input.openTop;
  useLayoutEffect(() => {
    const el = ref.current;
    if (el === null) return;
    if (input.temporarySpan) {
      heldTop.current ??= el.scrollTop;
      return;
    }
    const direct = input.openId !== null && input.openId === pressed.current && !input.revealOpen;
    const rememberedTop = direct ? el.scrollTop : heldTop.current;
    const placed = placedFor.current;
    if (rememberedTop === undefined && placed?.key === key) {
      // Fitting a different row height keeps the time at the top of the same span.
      if (placed.hourPx !== hourPx) {
        const minute = topMinute.current ?? (el.scrollTop / placed.hourPx) * 60;
        el.scrollTop = (minute * hourPx) / 60;
        placedFor.current = { key, hourPx };
      }
      return;
    }
    const top = openTop();
    if (input.revealOpen && input.openId && top === null) return;
    placedFor.current = { key, hourPx };
    pressed.current = null;
    heldTop.current = undefined;
    el.scrollTop = homeTop({
      from: hours.from,
      hourPx,
      viewPx: gridRoom(el).view,
      openTop: top,
      revealOpen: input.revealOpen,
      rememberedTop,
    });
    topMinute.current = (el.scrollTop / hourPx) * 60;
  });

  // A draw or another height can change the room the hours have; a scroll cannot.
  const roomOf = useRef<{ height: number; view: number } | null>(null);
  useLayoutEffect(() => {
    roomOf.current = null;
  });
  // A draw or a new height changes the room the hours have; a scroll cannot. One measurement for both grid kinds,
  // after placement: a new fitted height is set first, so the bounds are read at the new scale.
  useLayoutEffect(() => {
    const node = ref.current;
    if (node === null) return;
    const watch = { hourPx, fixedHourHeight, fitBehindDock, spanHours, setFittedHour, inView, roomOf, draw };
    const measure = () => measureGrid(node, watch);
    measure();
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [hourPx, fixedHourHeight, room, spanHours, fitBehindDock]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (el === null || input.focusMinute == null) return;
    const top = (input.focusMinute * hourPx) / 60;
    if (top < el.scrollTop || top + hourPx > el.scrollTop + gridRoom(el).view) {
      el.scrollTop = Math.max(0, top - hourPx);
    }
  }, [input.focusMinute, hourPx, hours.from]);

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
