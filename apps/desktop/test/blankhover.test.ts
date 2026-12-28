import { describe, expect, it } from "vitest";
import { acceptCalendarDrag, isCalendarType } from "../src/calendar-drag.js";

/**
 * A dropped file whose MIME type is unknown — empty or application/octet-stream — must have the
 * hover accepted, so the browser delivers the drop at all. The drop handler still ignores such a
 * file; string links stay alone.
 */

function hoverDrag(items: { kind: string; type: string }[]): Event {
  const event = new Event("dragover", { cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: { items, files: [] } });
  return event;
}

describe("a file dragged over the window with an unknown type", () => {
  it.each(["", "application/octet-stream"])("accepts the hover for type %j", (type) => {
    expect(isCalendarType(type)).toBe(false);
    const event = hoverDrag([{ kind: "file", type }]) as DragEvent;
    acceptCalendarDrag(event);
    expect(event.defaultPrevented).toBe(true);
  });

  it("leaves a string item with an empty type uncanceled", () => {
    const event = hoverDrag([{ kind: "string", type: "" }]) as DragEvent;
    acceptCalendarDrag(event);
    expect(event.defaultPrevented).toBe(false);
  });
});