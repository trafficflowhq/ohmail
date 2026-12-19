import type { FrameInner } from "./commands.js";
import type { LayoutPlan, Route, GoHow } from "./contract.js";
export function updateSearchFocus(
  focus: FrameInner["searchFocus"],
  pointer: LayoutPlan["pointer"],
  from: Route,
  next: Route,
  how?: GoHow,
) {
  if (next.place === "search" && next.open === null && how?.history !== "dismiss-preview") {
    const select = how?.selectSearch === true;
    // A touch navigation press opens Search without summoning the keyboard.
    focus.set(pointer !== "coarse" || from.place === "search" || select ? { select } : null);
  } else if (next.place !== "search" && from.place === "search") {
    focus.set(null);
  }
}
