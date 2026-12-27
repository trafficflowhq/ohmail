import { lazyView } from "../../frame/lazy-view.js";

/** The one door to the pane's own code, whichever way its verbs go. */
export const SecurityPane = lazyView(() =>
  import("./SecurityPane.js").then((m) => ({ default: m.SecurityPane })),
);
