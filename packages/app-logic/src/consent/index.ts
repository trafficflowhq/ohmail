/** The door of `consent`: the consent row (moved out of the web app's shell as it stood), the read it takes, and where a change travelled. */
/* Beside them, what a frame's places read from above: the row (`useConsent`) and the partition (`usePartition`). */
export * from "./consent-row.js";
export {
  calendarMember,
  readUiPreferences,
  type PreferenceOperation,
} from "@trafficflow/core/ui-preferences";
export { preferenceValues, usePreferences, type PreferenceView } from "./preferences.js";
export * from "./consent-state.js";
export * from "./consent-wire.js";
export * from "./partition.js";
export * from "./travelled-change.js";
export * from "./screener-acknowledgements.js";
