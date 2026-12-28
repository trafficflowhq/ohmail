import { useState, type RefObject } from "react";
import {
  addDays,
  clockOf,
  dayOfIso,
  isoOfDay,
  weekdayNames,
  weekdayOfDay,
  type HeldEdge,
  type PlainDate,
  type RangeActs,
  type RangeInput,
  type ViewEvent,
} from "@ohmail/app-logic/calendar";
import { newEventsCalendarOf } from "@ohmail/app-logic/calendar/setup";
import { EventChip } from "@ohmail/ui/calendar";
import { useFrame } from "../frame/commands.js";
import type { CalendarPlaceId, FrameCommands, LayoutPlan, Route } from "../frame/contract.js";
import type { CalendarSurfaceProps } from "./CalendarBody.js";
import { slotOnDay, useSlotDraft } from "./use-slot-draft.js";
import { shifted } from "./where.js";
import { weekLayout, weekSpan } from "../week/index.js";
import { calendarSearchWords, invitationWords } from "./use-agenda-panel.js";
import { DRAFT_EVENT, draftCalendars } from "./event-draft.js";
import type { CalendarViewProps, CalendarViewSettings } from "./view.js";
import type { DraftPreview } from "./NewEvent.js";
import { useLocale } from "../text/index.js";
import type { CalendarEventFace } from "./faces.js";
import { useEventActions } from "./use-event-actions.js";
import { PROPOSAL_DRAFT } from "./use-event-proposals.js";
import { useDrawnEvents } from "./later-letters.js";
import { useEventLetters } from "./use-event-letters.js";
import { useEventClipboard } from "./use-event-clipboard.js";
import { useEventDrag } from "./use-event-drag.js";
import { calendarDragHandler, calendarResizeHandler, canvasClickHandler } from "./canvas-gestures.js";

export function useCalendarCanvas(
  props: CalendarSurfaceProps,
  commands: FrameCommands,
  opened: CalendarEventFace | undefined,
  view: RefObject<HTMLDivElement | null>,
) {
  const { host } = useFrame();
  const locale = useLocale();
  const { route, port, zones, where, found, zone, stepDrag, endDrag } = props;
  const { settings, plan, agendaPanel, cursor, create, sources } = props;
  const actions = useEventActions(port, zones);
  const clipboard = useEventClipboard(props, actions, view, opened);
  const slots = useSlotDraft(
    !actions.proposal.draft && route.open === null && route.words.panel !== "new" ? create : null,
    where.place,
    stepDrag,
    endDrag,
    plan.device === "phone",
  );
  const moving = useEventDrag(actions, clipboard, where.place, zone, zones, where.today, stepDrag, endDrag);
  const { drag, preview: dragged, suppressClick, rangePreview, monthSelection } = moving;
  const canvasClick = canvasClickHandler(
    !actions.proposal.draft && route.open !== null,
    (repeated) => commands.event(null, { repeated }),
    suppressClick,
  );
  const [preview, setPreview] = useState<DraftPreview | null>(null);
  const { place, anchor, anchorDay, today, now, nowMs } = where;
  const go = (to: Partial<Route> & { place: CalendarPlaceId }) =>
    commands.go({ words: route.words.panel ? { panel: route.words.panel } : {}, ...to });
  const closePanel = () =>
    commands.go({ place, sub: route.sub, open: route.open, words: closedWords(route, place) });
  const edge = heldEdge(props);
  const extra =
    actions.proposal.preview(opened, useEventLetters(opened).letters) ??
    (route.words.panel === "new" ? preview?.face : null);
  const previewInvitation = opened?.invitation && opened.id === route.words.invitation ? opened : null;
  const drawn = useDrawnEvents(found.events, extra, previewInvitation);
  const open: FrameCommands["event"] = (ref) => {
    if (ref && [DRAFT_EVENT, PROPOSAL_DRAFT].includes(ref.event)) return;
    commands.event(ref);
  };
  const input: RangeInput = {
    events: drawn,
    anchor,
    today,
    nowMinute: now.minutes,
    zone,
    zones,
    weekStart: settings.weekStart,
    weekNumbers: settings.weekNumbers,
    open: opened?.id ?? route.open,
    device: plan.device,
  };
  const acts: RangeActs = {
    event: (e) => open(e === null ? null : e.ref),
    pick: (day) => go({ place, sub: day }),
    view: (view, day) => go({ place: view, sub: day }),
    reveal: (e) => go(revealMove(e, plan, agendaPanel.visible, settings)),
  };
  const onDrag = calendarDragHandler(
    actions,
    drag,
    route.words.panel === "new",
    preview,
    found.events,
    zone,
    zones,
  );
  const slot = slots.preview;
  const draftTone = slot && newEventTone(settings, sources);
  const dragPreview = slot?.kind === "time" ? draftSlotChip(slot, draftTone, locale) : dragged;
  const timeProps: CalendarViewProps = {
    anchor: anchorDay,
    events: drawn,
    hiddenBusy: found.hiddenBusy,
    capped: found.capped,
    edge,
    openId: opened?.id ?? route.open,
    revealOpen:
      route.open !== null &&
      (route.open === route.words.invitation ||
        (plan.device === "phone" && route.words.panel === "invitations")),
    clock: { zone, zones, nowMs },
    settings,
    plan,
    fixedHourHeight: host.device.build.surface === "phone" && plan.device === "phone",
    panel: agendaPanel.visible,
    cursor,
    stepDay:
      plan.device === "phone" && route.words.panel !== "new"
        ? (direction: -1 | 1) =>
            go({ place, sub: shifted(place, anchor, direction, weekLayout(plan, agendaPanel.visible).one) })
        : undefined,
    onOpen: open,
    onSlot: slots.startSlot,
    monthSelection: slot?.kind === "month" ? { ...slot, tone: draftTone } : monthSelection,
    drafting: route.words.panel === "new",
    onResizeTime: onDrag ? calendarResizeHandler(actions, found.events, preview, zone, zones) : undefined,
    onDrag,
    dragPreview: dragPreview ?? undefined,
    onDay: (day: PlainDate) => go({ place: "day", sub: isoOfDay(day) }),
  };
  return {
    actions,
    clipboard,
    menu: slots.menu,
    handlers: { onClickCapture: canvasClick, ...clipboard.hover },
    setPreview,
    rangePreview,
    go,
    closePanel,
    edge,
    input,
    acts,
    timeProps,
    dragging: !!(slot || dragged || rangePreview || actions.proposal.draft),
  };
}

/** On a dated search, closing must keep the query; elsewhere the invitation word rides along as before. */
function closedWords(route: Route, place: CalendarPlaceId): Route["words"] {
  return place === "calsearch" ? calendarSearchWords(route.words.q ?? "", false) : invitationWords(route);
}

/** A hit the shown week would not draw — a hidden weekend on a wide week — reveals its own day instead. */
function revealMove(
  e: ViewEvent,
  plan: LayoutPlan,
  panel: boolean,
  settings: CalendarViewSettings,
): Partial<Route> & { place: CalendarPlaceId } {
  const day = dayOfIso(e.ref.day);
  const hidden =
    day !== null &&
    !weekLayout(plan, panel).one &&
    !weekSpan(day, settings).some((d) => isoOfDay(d) === e.ref.day);
  return { place: hidden ? "day" : "week", sub: e.ref.day, open: e.id };
}

function heldEdge({ port, found, sources }: CalendarSurfaceProps): HeldEdge {
  const shown = sources.calendars.filter((calendar) => calendar.shown);
  const microsoft =
    shown.length > 0 &&
    shown.every((calendar) => sources.connections.get(calendar.connectionId)?.provider === "microsoft");
  return { ...found.edge, load: port.load, provider: microsoft ? "microsoft" : undefined };
}

function newEventTone(settings: CalendarSurfaceProps["settings"], sources: CalendarSurfaceProps["sources"]) {
  const target = newEventsCalendarOf(
    settings.newEventsCalendarId ?? null,
    draftCalendars(sources.calendars, sources.connections),
  );
  return target ? (sources.tones.get(target.id) ?? "neutral") : null;
}

function draftSlotChip(
  slot: Extract<NonNullable<ReturnType<typeof useSlotDraft>["preview"]>, { kind: "time" }>,
  tone: CalendarEventFace["tone"],
  locale: string,
) {
  const dayMinutes = 24 * 60;
  const through = Math.floor((slot.to - 1) / dayMinutes);
  const endDay = through ? dayOfIso(addDays(slot.day, through)) : null;
  const dayWord = endDay ? weekdayNames(locale, 0, "short")[weekdayOfDay(endDay)] : null;
  const title = `${clockOf(slot.from)}–${clockOf(slot.to % dayMinutes)}${dayWord ? ` ${dayWord}` : ""}`;
  return (day: string, hourHeight: number) => {
    const part = slotOnDay(slot, day);
    return (
      part && (
        <EventChip
          size="block"
          state="draft"
          drag="copy"
          title={title}
          before={part.before}
          after={part.after}
          tone={tone}
          place={{ top: (part.from * hourHeight) / 60, height: ((part.to - part.from) * hourHeight) / 60 }}
        />
      )
    );
  };
}
