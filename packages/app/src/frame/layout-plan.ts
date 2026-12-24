/**
 * The default layout follows the host's window. Under 700 wide one column
 * stands with the dock at its foot (a phone, and an unfolded phone that narrow, as the open Duo); from 700 on an
 * unfolded phone or narrow window is two columns beside an icon rail. An unfolded phone under a finger can
 * turn on its side from 840 on. Wider windows with a fine pointer have words and handles. A book (the window's posture) is two columns at
 * whatever width it holds them.
 */
import type { Appearance, LayoutPlan, Posture, SizeClass, WindowFacts } from "./contract.js";

const MEDIUM = 600;
const EXPANDED = 840;
const NARROW_DESKTOP = 1024;
/** With enlarged text the rail keeps its words down to here: who asks for larger text needs words most. */
const ENLARGED_WORDS = 960;
const SHORT = 480;
/**
 * Two columns stand side by side from 700 wide, the design's floor: the rail, a list and a letter at the reader's
 * width of 320 need about that much (studio `core/room.js`, FOLDABLES.md "Why 700"). The size class keeps its lines.
 */
const TWO_COLUMNS = 700;
const RIBBON_START = 392;
const RIBBON_END = 1024;
const RIBBON_SPLIT = 722;

export function canCycleMailLayout(w: WindowFacts): boolean {
  const width = w.layoutWidth ?? w.width;
  return w.posture === "flat" && width >= RIBBON_START && width < RIBBON_END;
}

function sizeOf(width: number): SizeClass {
  if (width < MEDIUM) return "compact";
  return width < EXPANDED ? "medium" : "expanded";
}

/** Every posture is named here; a new one is a compile error until it is laid out. */
function laidAsBook(posture: Posture): boolean {
  switch (posture) {
    case "flat":
      return false;
    case "book":
      return true;
    default:
      return posture satisfies never;
  }
}

export function layoutPlan(w: WindowFacts, preference?: Appearance["layout"]): LayoutPlan {
  const width = w.layoutWidth ?? w.width;
  // Enlarged text needs the room of the wider split, even in the icon-rail layout.
  const splitFloor = width < w.width ? EXPANDED : TWO_COLUMNS;
  // Calendar keeps the full week at its viewport breakpoint, even when text is enlarged.
  const size = sizeOf(w.width);
  const common = { size, short: w.height < SHORT, pointer: w.pointer } as const;
  /* A book's fold stands between the two columns at any width it holds them, half open under 700 too: nothing is laid
     on the crease. Upright under 840, on its side from 840. */
  if (laidAsBook(w.posture))
    return {
      ...common,
      device: "fold",
      pose: w.width >= EXPANDED ? "land" : null,
      book: true,
      rail: "icons",
      columns: 2,
      handles: false,
    };
  if (preference === "zero" && canCycleMailLayout(w)) {
    if (width < Math.max(RIBBON_SPLIT, splitFloor))
      return {
        ...common,
        device: "phone",
        pose: null,
        rail: "icons",
        columns: 1,
        handles: false,
        ribbon: "push",
      };
    return {
      ...common,
      device: "fold",
      pose: w.pointer === "coarse" && width >= EXPANDED ? "land" : null,
      rail: "icons",
      columns: 2,
      handles: false,
      ribbon: "split",
    };
  }
  if (width < splitFloor)
    return { ...common, device: "phone", pose: null, rail: "dock", columns: 1, handles: false };
  const enlarged = width < w.width && width >= ENLARGED_WORDS;
  if (width < EXPANDED || (w.pointer === "fine" && width <= NARROW_DESKTOP && !enlarged))
    return { ...common, device: "fold", pose: null, rail: "icons", columns: 2, handles: false };
  /* The unfolded phone on its side keeps the upright rail of icons, as its reference draws it: a rail of words there
     is the sidebar-icons setting turned off, which is Settings' to ask, never the frame's. */
  if (w.pointer === "coarse")
    return { ...common, device: "fold", pose: "land", rail: "icons", columns: 2, handles: false };
  return { ...common, device: "desktop", pose: null, rail: "words", columns: 2, handles: true };
}

export function detachedLayout(plan: LayoutPlan): LayoutPlan {
  return {
    ...plan,
    device: plan.device === "phone" ? "phone" : "desktop",
    handles: false,
    columns: 1,
    ribbon: undefined,
  };
}
