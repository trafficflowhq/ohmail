import type { CSSProperties } from "react";
import { cssPoint, cssRect } from "@ohmail/ui/viewport";
import type { CalendarEventFace } from "./faces.js";

function originalChips(view: HTMLElement, chip: HTMLElement, face: CalendarEventFace) {
  const record = chip.dataset.record;
  if (!record || face.ref.occurrence !== null || !chip.matches(".oh-ev")) return [chip];
  return [...view.querySelectorAll<HTMLElement>(".oh-ev[data-record]")].filter(
    (part) => part.dataset.record === record,
  );
}

/** Keep the original visible during a copy, even when the pointer stands still. */
export function dragLift(
  view: HTMLElement,
  chip: HTMLElement,
  face: CalendarEventFace,
  canCopy: boolean,
  copying: (active: boolean) => void,
) {
  const originals = originalChips(view, chip, face);
  const doc = chip.ownerDocument;
  let current: boolean | null = null;
  const update = (alt: boolean) => {
    const copy = canCopy && alt;
    if (copy === current) return;
    current = copy;
    copying(copy);
    for (const original of originals) {
      if (copy) delete original.dataset.drag;
      else original.dataset.drag = "lifted";
    }
  };
  const key = (event: KeyboardEvent) => {
    if (event.key === "Alt") update(event.type === "keydown");
  };
  return {
    start: (down: PointerEvent) => {
      chip.setPointerCapture?.(down.pointerId);
      view.dataset.calRangeHeld = "";
      update(down.altKey);
      doc.addEventListener("keydown", key, true);
      doc.addEventListener("keyup", key, true);
    },
    update,
    clear: () => {
      doc.removeEventListener("keydown", key, true);
      doc.removeEventListener("keyup", key, true);
      for (const original of originals) delete original.dataset.drag;
      delete view.dataset.calRangeHeld;
      if (current) copying(false);
      current = null;
    },
  };
}

export function labelPosition(view: HTMLElement, point: PointerEvent): CSSProperties {
  const box = cssRect(view);
  const { x, y } = cssPoint(point);
  // Keep the date and time in the view even in a narrow column or at the scroll edge.
  return {
    ...(x - box.left < box.width / 2 ? { left: x - box.left } : { right: box.right - x }),
    ...(y - box.top < box.height / 2 ? { top: y - box.top } : { bottom: box.bottom - y }),
  };
}

/** Measure the rendered label again when Alt changes its width without a pointer move. */
export function clearDragPreview(label: HTMLElement) {
  const view = label.closest(".cal-body-view");
  if (!view) return;
  label.style.translate = "";
  const bounds = cssRect(view);
  const box = cssRect(label);
  const previews = [...view.querySelectorAll('[data-drag="copy"]')].map(cssRect);
  const gap = 8;
  const positions = [{ x: box.left, y: box.top }];
  for (const preview of previews) {
    positions.push(
      { x: box.left, y: preview.bottom + gap },
      { x: box.left, y: preview.top - box.height - gap },
      { x: preview.right + gap, y: box.top },
      { x: preview.left - box.width - gap, y: box.top },
    );
  }
  const clear = positions.find(
    ({ x, y }) =>
      x >= bounds.left &&
      x + box.width <= bounds.right &&
      y >= bounds.top &&
      y + box.height <= bounds.bottom &&
      previews.every(
        (p) => x + box.width <= p.left || x >= p.right || y + box.height <= p.top || y >= p.bottom,
      ),
  );
  if (clear) label.style.translate = clear.x - box.left + "px " + (clear.y - box.top) + "px";
}
