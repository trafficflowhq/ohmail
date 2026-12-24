/**
 * WHERE A TIP STANDS, as numbers alone: the control's box, the tip's size and the window's room in, a place out.
 */
const GAP = 6;
const EDGE = 6;
/** A control this much wider than its tip takes the tip where the pointer is. */
const WIDE = 2;
/** How far from its control a tip may stand to leave its neighbours clear, and how many of them it steps past. */
const FAR = 110;
const STEPS = 4;

export type TipSide = "above" | "below" | "right" | "left";

export interface Box {
  readonly top: number;
  readonly left: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

interface Size {
  readonly width: number;
  readonly height: number;
}

const between = (low: number, high: number, value: number) => Math.max(low, Math.min(high, value));

/**
 * Where a tip stands: beside its control and never on it, on the side asked for where it fits and on the next one
 * where it does not, and within the window at every edge. `at` is the pointer's place along a wide control.
 * `taken` answers the box of another control a place would lie on, or null where it is free: a tip never hides
 * the button a person goes to next while there is room. A free side beside the control comes first; then the same
 * sides a little along the control's edge, clear of the one in the way; then the nearest free place past the
 * neighbours. Where none of these is free it stands beside its control, never far from it.
 */
export function placeTip(
  control: Box,
  tip: Size,
  room: Size,
  prefer: TipSide = "above",
  at?: number | null,
  taken?: (place: Box) => Box | null,
): { left: number; top: number; side: TipSide } {
  const order: readonly TipSide[] =
    prefer === "right"
      ? ["right", "left", "below", "above"]
      : prefer === "left"
        ? ["left", "right", "below", "above"]
        : prefer === "below"
          ? ["below", "above", "right", "left"]
          : ["above", "below", "right", "left"];
  const middle =
    at != null && control.width > tip.width * WIDE
      ? between(control.left, control.right, at)
      : control.left + control.width / 2;
  const left = between(EDGE, Math.max(EDGE, room.width - tip.width - EDGE), middle - tip.width / 2);
  const top = between(
    EDGE,
    Math.max(EDGE, room.height - tip.height - EDGE),
    control.top + control.height / 2 - tip.height / 2,
  );
  const stands: Record<TipSide, { left: number; top: number; fits: boolean }> = {
    above: { left, top: control.top - GAP - tip.height, fits: control.top - GAP - tip.height >= EDGE },
    below: {
      left,
      top: control.bottom + GAP,
      fits: control.bottom + GAP + tip.height <= room.height - EDGE,
    },
    right: {
      left: control.right + GAP,
      top,
      fits: control.right + GAP + tip.width <= room.width - EDGE,
    },
    left: { left: control.left - GAP - tip.width, top, fits: control.left - GAP - tip.width >= EDGE },
  };
  const boxAt = (x: number, y: number): Box => ({
    left: x,
    top: y,
    right: x + tip.width,
    bottom: y + tip.height,
    ...tip,
  });
  const inside = ({ left: x, top: y, right, bottom }: Box) =>
    x >= EDGE && y >= EDGE && right <= room.width - EDGE && bottom <= room.height - EDGE;
  const fitting = order.filter((s) => stands[s].fits);
  const free = fitting.find((s) => !taken?.(boxAt(stands[s].left, stands[s].top)));
  const along = (s: TipSide) => s === "above" || s === "below";
  /* Along the edge: past the one in the way to either hand, as long as the tip still touches the control's span. */
  const slid = (s: TipSide): Box | null => {
    const place = boxAt(stands[s].left, stands[s].top);
    const on = taken?.(place);
    if (!on) return place;
    const tries = along(s)
      ? [on.left - GAP - tip.width, on.right + GAP].map((x) => boxAt(x, place.top))
      : [on.top - GAP - tip.height, on.bottom + GAP].map((y) => boxAt(place.left, y));
    const touches = (at: Box) =>
      along(s)
        ? at.right > control.left && at.left < control.right
        : at.bottom > control.top && at.top < control.bottom;
    return tries.find((at) => inside(at) && touches(at) && !taken?.(at)) ?? null;
  };
  const apart = (at: Box) =>
    Math.max(control.left - at.right, at.left - control.right, 0) +
    Math.max(control.top - at.bottom, at.top - control.bottom, 0);
  /* Past the neighbours: away from the control on this side, until a place is free. */
  const past = (s: TipSide): Box | null => {
    let place = boxAt(stands[s].left, stands[s].top);
    for (let step = 0; step < STEPS && inside(place) && apart(place) <= FAR; step += 1) {
      const on = taken?.(place);
      if (!on) return place;
      if (s === "above") place = boxAt(place.left, on.top - GAP - tip.height);
      else if (s === "below") place = boxAt(place.left, on.bottom + GAP);
      else if (s === "right") place = boxAt(on.right + GAP, place.top);
      else place = boxAt(on.left - GAP - tip.width, place.top);
    }
    return null;
  };
  if (free === undefined && taken) {
    const of = (find: (s: TipSide) => Box | null) =>
      fitting.flatMap((side) => {
        const place = find(side);
        return place ? [{ side, place }] : [];
      });
    const near = of(slid)[0] ?? of(past).sort((a, b) => apart(a.place) - apart(b.place))[0];
    if (near) return { side: near.side, left: near.place.left, top: near.place.top };
  }
  const side =
    free ??
    fitting[0] ??
    (control.top > room.height - control.bottom ? ("above" as const) : ("below" as const));
  const stand = stands[side];
  return {
    side,
    left: between(EDGE, Math.max(EDGE, room.width - tip.width - EDGE), stand.left),
    top: between(EDGE, Math.max(EDGE, room.height - tip.height - EDGE), stand.top),
  };
}
