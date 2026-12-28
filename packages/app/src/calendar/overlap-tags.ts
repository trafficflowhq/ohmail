import { useMemo } from "react";
import { boundariesOf, type ZoneSource } from "@ohmail/app-logic/calendar";
import type { Text } from "../text/index.js";
import type { CalendarEventFace } from "./faces.js";

export function countsForOverlap(face: CalendarEventFace) {
  return (
    face.state !== "off" &&
    face.busy !== false &&
    face.letter?.cancelled !== true &&
    face.said?.answer !== "declined"
  );
}

export function overlapTags(
  event: CalendarEventFace,
  faces: readonly CalendarEventFace[],
  zone: string,
  zones: ZoneSource,
  t: Text,
  beside?: readonly CalendarEventFace[],
) {
  const at = boundariesOf(event, zone, zones);
  if (!at || !countsForOverlap(event)) return [];
  const allDay = event.start.kind === "date";
  const seen = new Set<string>();
  const others =
    beside && beside.length > 0
      ? [...faces, ...beside].filter((other) => !seen.has(other.id) && seen.add(other.id))
      : faces;
  return others.flatMap((other) => {
    if (other.id === event.id || !countsForOverlap(other) || (other.start.kind === "date") !== allDay)
      return [];
    const span = boundariesOf(other, zone, zones);
    return span && at.first < span.last && span.first < at.last
      ? [{ text: t("edit.overlaps", { title: other.title }), tone: other.tone }]
      : [];
  });
}

export function useOverlapTags(
  event: CalendarEventFace | undefined,
  faces: readonly CalendarEventFace[] | undefined,
  zone: string,
  zones: ZoneSource,
  t: Text,
  beside?: readonly CalendarEventFace[],
) {
  return useMemo(
    () => (event ? overlapTags(event, faces ?? [], zone, zones, t, beside) : []),
    [event, faces, zone, zones, t, beside],
  );
}
