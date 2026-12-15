import { paneGuards, paneJourneys } from "../bench/panes.js";
import { journeysOf } from "../bench/web.js";

export const GUARDS = paneGuards("settings-needs-action");

journeysOf("settings-needs-action", () => {
  paneJourneys("settings-needs-action", GUARDS, "action-switch");
});
