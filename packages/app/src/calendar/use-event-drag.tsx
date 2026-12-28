import {
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { clockOf, daySpanOf, eventTimeOf, wallSpanOf, type ZoneSource } from "@ohmail/app-logic/calendar";
import { EventChip } from "@ohmail/ui/calendar";
import { cssRect } from "@ohmail/ui/viewport";
import type { CalendarEventFace } from "./faces.js";
import { changedTimes, changeFromDrag, type EventChange } from "./event-time-change.js";
import { calendarInterval } from "./event-words.js";
import { clearDragPreview, dragLift, labelPosition } from "./drag-lift.js";
import type { EventClipboard } from "./use-event-clipboard.js";
import type { EventActions } from "./use-event-actions.js";
import type { DayEdge, TimedSegment } from "./view.js";
import { dayDelta, dayTarget, DROP, listenDrag, rangeBoxes, scrollDrag } from "./calendar-drag-target.js";
import { slotOnDay } from "./use-slot-draft.js";
import { useLocale, useText } from "../text/index.js";

const DAY_MINUTES = 24 * 60;
const DRAG_DISTANCE = 4;
const HOLD_MS = 420;

type DaySpan = NonNullable<ReturnType<typeof daySpanOf>>;
type DropKind = "month" | "time" | "all-day";
type TimeSlot = { day: string; from: number; to: number };

interface DestinationPreview {
  span: DaySpan;
  slot: TimeSlot | null;
  when: string;
}

interface Destination {
  change: EventChange | null;
  preview: DestinationPreview | null;
}

interface DragPreview extends DestinationPreview {
  face: CalendarEventFace;
  kind: DropKind;
  compact: boolean;
  boxes: ReturnType<typeof rangeBoxes>;
  label: CSSProperties;
}

interface DragCallbacks {
  span: DaySpan | null;
  stepDay?: (direction: -1 | 1) => void;
  destination: (days: number, delta: number | null) => Destination | null;
  preview: (copy: DragPreview | null) => void;
  done: () => void;
  absorbClick: () => void;
  canCopy: boolean;
  copying: (active: boolean) => void;
  commit: (change: EventChange, copy: boolean) => void;
}

function dropKind(source: HTMLElement | null): DropKind | null {
  const kind = source?.dataset.calDropKind;
  return kind === "time" || kind === "month" || kind === "all-day" ? kind : null;
}

function verticalDelta(down: PointerEvent, point: PointerEvent, start: DOMRect, target: HTMLElement) {
  const end = target.getBoundingClientRect();
  return ((point.clientY - end.top) / end.height - (down.clientY - start.top) / start.height) * DAY_MINUTES;
}

function trackDrag(
  chip: HTMLElement,
  down: PointerEvent,
  face: CalendarEventFace,
  edge: DayEdge | undefined,
  dayOrigin: string | undefined,
  { preview, absorbClick, done, commit, destination, span, stepDay, canCopy, copying }: DragCallbacks,
) {
  const view = chip.closest<HTMLElement>(".cal-body-view");
  if (!view) return null;
  const source = chip.closest<HTMLElement>(DROP) ?? dayTarget(view, down);
  const kind = dayOrigin ? "month" : dropKind(source);
  const sourceDay =
    edge && span && kind !== "time"
      ? edge === "start"
        ? span.first
        : span.last
      : (dayOrigin ?? source?.dataset.calDropDay);
  if (!kind || !sourceDay) return null;
  const start = (source ?? chip).getBoundingClientRect();
  const sourceBox = cssRect(chip);
  const origin = kind === "month" ? chip.parentElement : view;
  const rowOffset = sourceBox.top - (origin ? cssRect(origin).top : sourceBox.top);
  const doc = chip.ownerDocument;
  const lift = dragLift(view, chip, face, canCopy, copying);
  const touch = down.pointerType === "touch";
  const holdToMove = touch && !(edge && kind === "time");
  let held = false;
  let aborted = false;
  let target: HTMLElement | null = null;
  let drop: Destination | null = null;
  const activate = () => {
    held = true;
    lift.start(down);
  };
  const timer = holdToMove ? setTimeout(activate, HOLD_MS) : null;

  const clear = () => {
    if (timer !== null) clearTimeout(timer);
    scroller?.stop();
    if (target) delete target.dataset.calDropActive;
    target = null;
    drop = null;
    lift.clear();
    preview(null);
  };
  const cleanup = () => {
    clear();
    detach();
    done();
  };

  const draw = (point: PointerEvent) => {
    if (target) delete target.dataset.calDropActive;
    target = dayTarget(view, point, kind);
    const day = target?.dataset.calDropDay;
    const delta = target && kind === "time" ? verticalDelta(down, point, start, target) : null;
    drop =
      day && (delta === null || Number.isFinite(delta)) ? destination(dayDelta(sourceDay, day), delta) : null;
    const copy = drop?.preview;
    if (!copy) {
      preview(null);
      return;
    }
    if (target && kind === "month") target.dataset.calDropActive = "";
    preview(previewAt(view, point, kind, face, copy, rowOffset, sourceBox.height, !!dayOrigin));
  };

  const scroller =
    kind === "time" || kind === "month"
      ? scrollDrag(view, kind, draw, kind === "time" ? stepDay : undefined)
      : null;
  const move = (point: PointerEvent) => {
    if (point.pointerId !== down.pointerId || aborted) return;
    if (point.altKey && !canCopy) return abort();
    const distance = Math.abs(point.clientY - down.clientY) + Math.abs(point.clientX - down.clientX);
    if (!held && distance < DRAG_DISTANCE) return;
    if (!held && holdToMove) return cleanup();
    if (!held) activate();
    lift.update(point.altKey);
    point.preventDefault();
    if (scroller) scroller.move(point);
    else draw(point);
  };
  const end = (point: PointerEvent) => {
    if (point.pointerId !== down.pointerId) return;
    // Use the last tracked change, including targets the action must refuse.
    const duplicate = canCopy && point.altKey;
    const valid = held && !aborted && (!point.altKey || duplicate) && dayTarget(view, point, kind);
    const change =
      valid && drop
        ? (drop.change ?? (duplicate ? { kind: "time" as const, days: 0, minutes: 0 } : null))
        : null;
    cleanup();
    // A press ended by Escape opens nothing either, even one that never moved.
    if (held || aborted) absorbClick();
    if (change) commit(change, duplicate);
  };
  const keepTouch = (point: TouchEvent) => {
    if (held && !aborted && point.cancelable) point.preventDefault();
  };
  const cancel = (point: PointerEvent) => {
    if (point.pointerId === down.pointerId) cleanup();
  };
  const abort = () => {
    aborted = true;
    clear();
  };
  const escape = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || aborted) return;
    event.preventDefault();
    event.stopPropagation();
    abort();
  };

  const detach = listenDrag(doc, touch ? keepTouch : null, { move, end, cancel, escape, cleanup });
  return cleanup;
}

function previewAt(
  view: HTMLElement,
  point: PointerEvent,
  kind: DropKind,
  face: CalendarEventFace,
  { span, slot, when }: DestinationPreview,
  rowOffset: number,
  height: number,
  compact: boolean,
): DragPreview {
  return {
    span,
    slot,
    when,
    face,
    kind,
    compact,
    boxes: compact || kind === "time" ? [] : rangeBoxes(view, kind, span, rowOffset, height),
    label: labelPosition(view, point),
  };
}

function eventDestination(
  face: CalendarEventFace,
  change: EventChange | null,
  zone: string,
  zones: ZoneSource,
) {
  if (!change) return face;
  const times = changedTimes(change, face, zone, zones);
  const start = times?.start && eventTimeOf(times.start);
  const end = times?.end && eventTimeOf(times.end);
  return start && end ? { ...face, start, end } : null;
}

function timedSlot(event: CalendarEventFace, span: DaySpan, zone: string, zones: ZoneSource) {
  const wall = wallSpanOf(event, zone, zones);
  if (!wall || span.startMinute === null) return null;
  return { day: span.first, from: span.startMinute, to: span.startMinute + wall.to - wall.from };
}

function describeDestination(
  event: CalendarEventFace | null,
  zone: string,
  zones: ZoneSource,
  timed: boolean,
  when: (event: CalendarEventFace) => string,
): DestinationPreview | null {
  const span = event && daySpanOf(event, zone, zones);
  if (!event || !span) return null;
  const slot = timed ? timedSlot(event, span, zone, zones) : null;
  return timed && !slot ? null : { span, slot, when: when(event) };
}

function destinationForDrag(
  face: CalendarEventFace,
  resize: DayEdge | undefined,
  segment: TimedSegment | undefined,
  span: DaySpan | null,
  zone: string,
  zones: ZoneSource,
  when: (event: CalendarEventFace) => string,
): DragCallbacks["destination"] {
  const changeAt = changeFromDrag(face, resize, segment, span, zone, zones);
  return (days, delta) => {
    const change = changeAt(days, delta);
    if (change === undefined) return null;
    const event = eventDestination(face, change, zone, zones);
    return { change, preview: describeDestination(event, zone, zones, delta !== null, when) };
  };
}

export function useEventDrag(
  actions: EventActions,
  clipboard: EventClipboard,
  page: string,
  zone: string,
  zones: ZoneSource,
  today: string,
  stepDay?: (direction: -1 | 1) => void,
  endDrag?: () => void,
) {
  const t = useText("calendar");
  const locale = useLocale();
  const [copying, setCopying] = useState(false);
  const [ghost, showGhost] = useState<DragPreview | null>(null);
  const stop = useRef<(() => void) | null>(null);
  const suppress = useRef<HTMLElement | null>(null);
  const latest = useRef({ actions, clipboard });
  latest.current = { actions, clipboard };
  const step = useRef(stepDay);
  step.current = stepDay;
  useLayoutEffect(() => () => stop.current?.(), [page, zone]);

  function drag(
    face: CalendarEventFace,
    press: ReactPointerEvent<HTMLElement>,
    local?: (change: EventChange) => void,
    origin?: TimedSegment | string,
  ) {
    if (press.button !== 0 || stop.current) return;
    // A second finger that already cancelled the first must not start a fresh drag.
    if (press.pointerType === "touch" && press.isPrimary === false) return;
    const expected = local ? undefined : actions.moveVersion(face);
    const chip = press.currentTarget;
    const edge = (press.target as HTMLElement).closest<HTMLElement>("[data-cal-resize]")?.dataset.calResize;
    const resize: DayEdge | undefined = edge === "start" || edge === "end" ? edge : undefined;
    const canCopy = !local && !resize && clipboard.canCopy(face);
    if (press.altKey && !canCopy) return;
    if (!local && !expected && !face.pendingCreate && !press.altKey) return;
    const span = daySpanOf(face, zone, zones);
    const dayOrigin = typeof origin === "string" ? origin : undefined;
    stop.current = trackDrag(chip, press.nativeEvent, face, resize, dayOrigin, {
      span,
      stepDay: stepDay && ((direction) => step.current?.(direction)),
      destination: destinationForDrag(
        face,
        resize,
        typeof origin === "string" ? undefined : origin,
        span,
        zone,
        zones,
        (event) => calendarInterval(event, zone, zones, today, locale, t),
      ),
      canCopy,
      copying: setCopying,
      preview: showGhost,
      done: () => {
        stop.current = null;
        endDrag?.();
      },
      absorbClick: () => {
        suppress.current = chip;
        setTimeout(() => {
          if (suppress.current === chip) suppress.current = null;
        }, 0);
      },
      commit: (change, duplicate) => {
        if (duplicate && change.kind === "time") latest.current.clipboard.copy(face, change);
        else if (local) local(change);
        else if (expected || face.pendingCreate) latest.current.actions.start(face, change, chip, expected);
      },
    });
  }

  return {
    drag,
    monthSelection: ghost?.compact
      ? { first: ghost.span.first, last: ghost.span.last, tone: ghost.face.tone }
      : undefined,
    rangePreview: ghost && <DragRange ghost={ghost} copying={copying} />,
    preview: ghost?.slot
      ? (day: string, hourHeight: number) => {
          const part = ghost.slot && slotOnDay(ghost.slot, day);
          return (
            part && (
              <EventChip
                size="block"
                drag="copy"
                title={ghost.face.title}
                before={part.before}
                after={part.after}
                tone={ghost.face.tone}
                second={clockOf(part.from)}
                place={{
                  top: (part.from * hourHeight) / 60,
                  height: ((part.to - part.from) * hourHeight) / 60,
                }}
              />
            )
          );
        }
      : null,
    suppressClick: (event: MouseEvent) => {
      if (event.detail && suppress.current?.contains(event.target as Node)) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
  };
}

function DragRange({ ghost, copying }: { ghost: DragPreview; copying: boolean }) {
  const label = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (label.current) clearDragPreview(label.current);
  });
  const t = useText("calendar");
  return (
    <>
      {ghost.boxes.map((box) => (
        <div key={box.top} className="cal-day-range-preview" style={box}>
          <EventChip
            {...(ghost.kind === "month"
              ? { size: "line" as const, run: ghost.span.allDay || ghost.span.first !== ghost.span.last }
              : { size: "pill" as const })}
            drag="copy"
            title={ghost.face.title}
            tone={ghost.face.tone}
          />
        </div>
      ))}
      <div ref={label} role="status" className="cal-drag-when" style={ghost.label}>
        {copying && <span>{t("actions.copy")} </span>}
        {ghost.when}
      </div>
    </>
  );
}
