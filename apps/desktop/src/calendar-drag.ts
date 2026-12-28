/**
 * The calendar-file drag helpers, shared by the window entry: the MIME test the drop filter
 * uses, and the dragover acceptance that makes the browser deliver a calendar file's drop.
 * Files are protected during dragover, so the acceptance inspects the item list only.
 */

/** A MIME type is a calendar type when its essence (before the first `;`) is text/calendar. */
export function isCalendarType(type: string): boolean {
  return type.split(";")[0]!.trim().toLowerCase() === "text/calendar";
}

/** Accepts a dragover whose items carry a calendar file; leaves links and other types alone. */
export function acceptCalendarDrag(event: DragEvent): void {
  const items = event.dataTransfer?.items;
  if (!items) return;
  for (const item of Array.from(items)) {
    if (item.kind === "file" && isCalendarType(item.type)) {
      event.preventDefault();
      return;
    }
  }
}