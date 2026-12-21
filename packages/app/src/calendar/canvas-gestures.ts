import type { MouseEventHandler } from "react";
import type { CalendarEventFace } from "./faces.js";
import type { DraftPreview } from "./NewEvent.js";
import type { EventActions } from "./use-event-actions.js";
import type { useEventDrag } from "./use-event-drag.js";
import type { CalendarViewProps } from "./view.js";
import type { ZoneSource } from "@ohmail/app-logic/calendar";
import { changedTimes, type EventChange } from "./event-time-change.js";
import { PROPOSAL_DRAFT } from "./use-event-proposals.js";

export function canvasClickHandler(
  open: boolean,
  /** Closes the open event; `repeated` for a click that was not the first of its pointer's sequence. */
  close: (repeated: boolean) => void,
  suppress: MouseEventHandler<HTMLDivElement>,
): MouseEventHandler<HTMLDivElement> {
  return (event) => {
    suppress(event);
    if (event.defaultPrevented || !open) return;
    const target = event.target as Element;
    if (!event.currentTarget.contains(target)) return;
    if (target.closest(".oh-ecard, .oh-over, .cal-event-panel, button, a, input, select, textarea")) return;
    event.stopPropagation();
    close(event.detail > 1);
  };
}

export function calendarDragHandler(
  actions: EventActions,
  drag: ReturnType<typeof useEventDrag>["drag"],
  drafting: boolean,
  preview: DraftPreview | null,
  events: readonly CalendarEventFace[],
  zone: string,
  zones: ZoneSource,
): CalendarViewProps["onDrag"] {
  if (actions.busy || actions.question) return undefined;
  return (id, press, segment) => {
    if (actions.proposal.draft) {
      if (id === PROPOSAL_DRAFT) drag(actions.proposal.draft, press, actions.proposal.adjust, segment);
      return;
    }
    if (drafting) {
      if (preview && id === preview.face.id)
        drag(preview.face, press, (change) => adjustDraft(preview, change, zone, zones), segment);
      return;
    }
    const face = events.find((event) => event.id === id);
    const editing = press.currentTarget.closest(".cal-body-view")?.querySelector(".oh-ecard[data-editing]");
    if (face && !editing) drag(face, press, undefined, segment);
  };
}

function adjustDraft(preview: DraftPreview, change: EventChange, zone: string, zones: ZoneSource) {
  const times = changedTimes(change, preview.face, zone, zones);
  if (times) preview.moveRange(times);
}

export function calendarResizeHandler(
  actions: EventActions,
  events: readonly CalendarEventFace[],
  preview: DraftPreview | null,
  zone: string,
  zones: ZoneSource,
): NonNullable<CalendarViewProps["onResizeTime"]> {
  return (id, edge, minutes, anchor) => {
    const change = { kind: "resize-time", edge, minutes } as const;
    if (id === PROPOSAL_DRAFT) {
      actions.proposal.adjust(change);
      return;
    }
    if (preview && id === preview.face.id) {
      adjustDraft(preview, change, zone, zones);
      return;
    }
    const face = events.find((event) => event.id === id);
    if (face) actions.start(face, change, anchor);
  };
}

export function openFace(
  route: { open: string | null; words: { panel?: string; invitation?: string } },
  events: readonly CalendarEventFace[],
  beside?: readonly CalendarEventFace[],
  pending?: CalendarEventFace | null,
) {
  if (route.open === null || route.words.panel === "new") return undefined;
  const selected =
    events.find((event) => event.id === route.open) ?? beside?.find((event) => event.id === route.open);
  if (selected || pending?.id !== route.open || pending.id !== route.words.invitation) return selected;
  // The earlier appointment can still be on this day while its new time awaits an answer.
  if (pending.waits) return pending;
  return events.find((event) => event.recordId === pending.invitation?.invitation.calendarEventId) ?? pending;
}
