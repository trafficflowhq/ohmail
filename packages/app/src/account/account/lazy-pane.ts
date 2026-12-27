import { lazyView } from "../../frame/lazy-view.js";

/** The one door to the pane's own code, whichever way its verbs go. */
export const AccountPane = lazyView(() =>
  import("./AccountPane.js").then((m) => ({ default: m.AccountPane })),
);
