import { useCallback, useEffect, useRef, type PointerEvent, type RefObject } from "react";
import type { CalendarEventRecord } from "@ohmail/app-logic/calendar";
import { useKeyBindings } from "@ohmail/app-logic/keys";
import { useFrame, useReport } from "../frame/commands.js";
import { useText } from "../text/index.js";
import type { CalendarSurfaceProps } from "./CalendarBody.js";
import { dayTarget, DROP } from "./calendar-drag-target.js";
import { copyKeys, copyVerb, freeToCopy, type CopyVerb } from "./copy-keys.js";
import { slotShift, type Slot } from "./event-copy.js";
import type { CalendarEventFace } from "./faces.js";
import type { EventActions } from "./use-event-actions.js";
import { useCopyEvent } from "./use-copy-event.js";

type Selection = { snapshot: CalendarEventRecord; face: CalendarEventFace; series: boolean; cut?: string };
/* The cell is the fallback when the document cannot probe: jsdom has no elementFromPoint. */
type Point = { clientX: number; clientY: number; cell: HTMLElement };
/* A lane or a month week is kept too: the paste resolves the day from its cells. */
const HOVER = `${DROP}, [data-cal-all-day-lane], .oh-mo-week`;

export function useEventClipboard(
  props: CalendarSurfaceProps,
  actions: EventActions,
  view: RefObject<HTMLDivElement | null>,
  opened?: CalendarEventFace,
) {
  const { where, route, port, zone, zones, cursor, keysHere } = props;
  const { host } = useFrame();
  const t = useText("calendar");
  const e = useText("event");
  const report = useReport();
  const { source, copy } = useCopyEvent(props);
  const buffer = useRef<Selection | null>(null);
  const hover = useRef<Point | null>(null);
  const clearHover = useCallback(() => (hover.current = null), []);
  useEffect(() => {
    buffer.current = null;
  }, [host.engine, port]);
  useEffect(() => {
    clearHover();
  }, [where.place, where.anchor, cursor, clearHover]);
  const enabled =
    keysHere &&
    !route.stage &&
    route.words.panel !== "new" &&
    !actions.busy &&
    !actions.question &&
    !actions.proposal.draft;
  const available = (verb: CopyVerb, event: Event, face = opened) => {
    const root = view.current;
    if (
      !enabled ||
      !root ||
      !freeToCopy(event, root.ownerDocument) ||
      root.querySelector(".oh-ecard[data-editing]")
    )
      return false;
    if (verb === "paste") return !!buffer.current;
    return !!face && !!source(face) && (verb !== "cut" || !!actions.moveVersion(face, true));
  };
  const remember = (face: CalendarEventFace, series: boolean, cut?: string) => {
    const snapshot = source(face, series);
    if (!snapshot) return report(e("refusal.changed"));
    buffer.current = { face, series, cut, snapshot };
    report(t(cut ? "actions.cutReady" : "actions.copied"));
  };
  const paste = (slot: Slot, anchor: HTMLElement) => {
    const item = buffer.current;
    if (!item) return;
    const shift = slotShift(item.face, slot, zone, zones);
    if (!shift) return report(e("refusal.changed"));
    if (!item.cut) return copy(item.face, shift, item.series, item.snapshot);
    if (!shift.days && !shift.minutes) return;
    if (!actions.moveVersion(item.face, true)) return report(e("refusal.readOnly"));
    buffer.current = null;
    actions.start(item.face, { kind: "time", ...shift }, anchor, item.cut);
  };
  const run = (verb: CopyVerb, event: Event, face = opened) => {
    if (verb === "paste") {
      const anchor = event.target instanceof HTMLElement ? event.target : view.current;
      // The day may have scrolled under a still pointer, so resolve the point again here.
      const slot = pointedSlot(view, hover.current) ?? { day: where.anchor, minute: cursor ?? undefined };
      if (anchor) paste(slot, anchor);
    } else if (face && verb === "duplicate") {
      const shift = slotShift(face, "next", zone, zones);
      if (shift) copy(face, shift);
    } else if (face) remember(face, false, verb === "cut" ? actions.moveVersion(face, true) : undefined);
  };
  useKeyBindings(copyKeys(t, run, available), "view");
  // Desktop Edit commands may arrive without a keydown.
  useEffect(() => {
    const doc = view.current?.ownerDocument;
    if (!doc) return;
    const handle = (event: ClipboardEvent) => {
      const verb = event.type;
      if (verb !== "copy" && verb !== "cut" && verb !== "paste") return;
      if (doc.querySelector('[aria-modal="true"]:not(.oh-ecard)') || !available(verb, event)) return;
      event.preventDefault();
      run(verb, event);
    };
    doc.addEventListener("copy", handle);
    doc.addEventListener("paste", handle);
    doc.addEventListener("cut", handle);
    // Without a pointer event the window can regain focus: drop the stale point.
    const win = doc.defaultView;
    win?.addEventListener("blur", clearHover);
    win?.addEventListener("pagehide", clearHover);
    return () => {
      doc.removeEventListener("copy", handle);
      doc.removeEventListener("paste", handle);
      doc.removeEventListener("cut", handle);
      win?.removeEventListener("blur", clearHover);
      win?.removeEventListener("pagehide", clearHover);
    };
  });
  return {
    copy,
    paste,
    canPaste: () => enabled && !!buffer.current,
    remember,
    cut: (face: CalendarEventFace) => {
      const version = actions.moveVersion(face, true);
      return version ? () => remember(face, false, version) : undefined;
    },
    canCopy: (face: CalendarEventFace) => !!source(face),
    series: (face: CalendarEventFace) => (source(face, true) ? () => remember(face, true) : undefined),
    chipKey: (id: string, event: KeyboardEvent) => {
      const verb = copyVerb(event);
      if (!verb || verb === "paste") return;
      const face =
        props.found.events.find((item) => item.id === id) ??
        props.beside?.events.find((item) => item.id === id);
      if (!face || !available(verb, event, face)) return;
      event.preventDefault();
      run(verb, event, face);
    },
    hover: hoverProps(hover, clearHover),
  };
}

function hoverProps(hover: RefObject<Point | null>, clear: () => void) {
  return {
    onPointerLeave: clear,
    onPointerMoveCapture: (event: PointerEvent<HTMLDivElement>) => {
      const cell = (event.target as Element).closest<HTMLElement>(HOVER);
      hover.current = cell ? { clientX: event.clientX, clientY: event.clientY, cell } : null;
    },
  };
}

export type EventClipboard = ReturnType<typeof useEventClipboard>;

function pointedSlot(view: RefObject<HTMLDivElement | null>, point: Point | null): Slot | null {
  const root = view.current;
  if (!root || !point) return null;
  const doc = root.ownerDocument;
  let cell: HTMLElement | null;
  if (typeof doc.elementFromPoint === "function") {
    // A surface from elsewhere on top says nothing about the day: leave it to the cursor.
    const top = doc.elementFromPoint(point.clientX, point.clientY);
    if (!top || !root.contains(top)) return null;
    cell = dayTarget(root, point);
  } else {
    cell = point.cell;
  }
  if (!cell || !root.contains(cell)) return null;
  const day = cell.dataset.calDropDay;
  if (!day) return null;
  if (cell.dataset.calDropKind !== "time") return { day };
  const { top, height } = cell.getBoundingClientRect();
  if (height <= 0) return { day };
  const step = 15;
  const minute = ((point.clientY - top) * 1440) / height;
  return { day, minute: Math.max(0, Math.min(1440 - step, Math.floor(minute / step) * step)) };
}
