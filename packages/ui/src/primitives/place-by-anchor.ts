/** Where a floating list stands: under its anchor where it fits, else over it, and always inside the window. */

/** The room between the list and its anchor, and to the window's edge. */
export const ANCHOR_GAP = 8;
export const WINDOW_EDGE = 10;

export function placeByAnchor(
  anchor: { top: number; bottom: number; left: number; right: number },
  size: { width: number; height: number },
  viewport: { width: number; height: number },
): { top: number; left: number; side: "below" | "above" } {
  const below = viewport.height - WINDOW_EDGE - (anchor.bottom + ANCHOR_GAP);
  const above = anchor.top - ANCHOR_GAP - WINDOW_EDGE;
  const side = size.height <= below || (size.height > above && below >= above) ? "below" : "above";
  const wanted = side === "below" ? anchor.bottom + ANCHOR_GAP : anchor.top - ANCHOR_GAP - size.height;
  /* The near edge is pinned to the window; a list larger than the window caps itself in its own style. */
  const top = Math.max(WINDOW_EDGE, Math.min(wanted, viewport.height - WINDOW_EDGE - size.height));
  const left = Math.max(WINDOW_EDGE, Math.min(anchor.left, viewport.width - WINDOW_EDGE - size.width));
  return { top, left, side };
}
