import type { FrameInner } from "./commands.js";
import type { LayoutPlan, Route, GoHow } from "./contract.js";
export function updateSearchFocus(
  focus: FrameInner["searchFocus"],
  { pointer, rail }: Pick<LayoutPlan, "pointer" | "rail">,
  from: Route,
  next: Route,
  how?: GoHow,
) {
  if (next.place === "search" && next.open === null && how?.history !== "dismiss-preview") {
    const select = how?.selectSearch === true;
    // A tap or a filter on the opened list asks for nothing: stay silent so the keyboard stays down.
    if (
      pointer === "coarse" &&
      from.place === "search" &&
      from.open === null &&
      how?.replace === true &&
      !select
    )
      return;
    // On the phone a press on Search opens it ready to type, as a mouse has it; coming back to it from the calendar
    // does not. A touch screen with a rail keeps its keyboard down: there it would take half of what is looked at.
    const pressed = rail === "dock" && how?.whole === true;
    const ready = pointer !== "coarse" || pressed || from.place === "search" || select;
    focus.set(ready ? { select } : null);
  } else if (from.place === "search" && (next.place !== "search" || next.open !== null)) {
    focus.set(null);
  }
}
