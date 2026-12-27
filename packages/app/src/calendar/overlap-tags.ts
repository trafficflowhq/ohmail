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
) {
  const at = boundariesOf(event, zone, zones);
  if (!at || !countsForOverlap(event)) return [];
  const allDay = event.start.kind === "date";
  return faces.flatMap((other) => {
    if (other.id === event.id || !countsForOverlap(other) || (other.start.kind === "date") !== allDay)
      return [];
    const span = boundariesOf(other, zone, zones);
    return span && at.first < span.last && span.first < at.last
      ? [{ text: t("edit.overlaps", { title: other.title }), tone: other.tone }]
      : [];
  });
}
