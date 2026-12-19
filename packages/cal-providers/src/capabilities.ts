import { capabilitiesOf } from "@ohmail/cal-core";
import type { ProofPlace } from "./repeat-shapes.js";

// The feed and device can share these field rules without importing any network adapter.
export { capabilitiesOf, refusalFor, type CalendarCapability } from "@ohmail/cal-core";

export function providerOptions(place: ProofPlace) {
  return capabilitiesOf(place, { access: "owner" });
}
