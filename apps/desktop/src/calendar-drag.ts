/**
 * The calendar-file drag helpers, shared by the window entry: the MIME test the drop filter
 * uses, and the dragover acceptance that makes the browser deliver a calendar file's drop.
 * Files are protected during dragover, so the acceptance inspects the item list only.
 */

import { isCalendarMime as isCalendarType } from "@ohmail/client-engine";

export { isCalendarType };

/** Accepts a dragover whose items carry a calendar file, or one whose file type is unknown
 * (empty or application/octet-stream — the browser will still deliver such a drop);
 * leaves links and other known types alone. */
export function acceptCalendarDrag(event: DragEvent): void {
  const items = event.dataTransfer?.items;
  if (!items) return;
  for (const item of Array.from(items)) {
    if (item.kind !== "file") continue;
    const base = (item.type.split(";")[0] ?? "").trim().toLowerCase();
    if (isCalendarType(item.type) || base === "" || base === "application/octet-stream") {
      event.preventDefault();
      return;
    }
  }
}