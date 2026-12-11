/** One fold as the host reports it, in window coordinates. */
export interface FoldShape {
  readonly bounds: { readonly x: number; readonly y?: number; readonly w: number; readonly h?: number };
  readonly state: "flat" | "half";
  readonly orientation: "horizontal" | "vertical";
  readonly occlusion: "none" | "full";
}

/** The fold's midpoint and the band it keeps clear. */
export interface FoldLine {
  readonly at: number;
  readonly band: number;
  readonly floor: number;
  readonly orientation: FoldShape["orientation"];
}

export const BOOK_SIDE_MIN = 300;
export const FOLD_KEEP = 8;
export const FOLD_LIST_MIN = 260;
const TWO_COLUMNS = 700;

export function foldLineOf(
  window: { readonly width: number; readonly height?: number },
  folds: readonly FoldShape[],
): FoldLine | null {
  for (const fold of folds) {
    const half = fold.state === "half";
    const separates = half || fold.occlusion === "full";
    const keep = half ? FOLD_KEEP : 0;
    if (fold.orientation === "horizontal") {
      const { y, h } = fold.bounds;
      if (!separates || window.height === undefined || y === undefined || h === undefined) continue;
      if (y <= keep || y + h + keep >= window.height) continue;
      return { at: y + h / 2, band: h + 2 * keep, floor: 0, orientation: "horizontal" };
    }

    const { x, w } = fold.bounds;
    if (x < BOOK_SIDE_MIN || window.width - x - w < BOOK_SIDE_MIN) continue;
    const wide = window.width >= TWO_COLUMNS;
    if (!wide && !separates) continue;
    return {
      at: x + w / 2,
      band: separates ? w + 2 * keep : 0,
      floor: wide && !separates ? FOLD_LIST_MIN : 0,
      orientation: "vertical",
    };
  }
  return null;
}
