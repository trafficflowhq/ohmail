import type { CssRect } from "../geometry/index.js";

/** Positive-height vertical overlap between the viewport and a card box. */
export function overlapsViewport(root: { top: number; bottom: number }, r: CssRect): boolean {
  return root.bottom > root.top && r.height > 0 && r.bottom > root.top && r.top < root.bottom;
}
