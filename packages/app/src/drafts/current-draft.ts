import type { Route } from "../frame/contract.js";
import type { Writing } from "../write/ports.js";

/** Write shows one provisional row until its editor has a saved draft. */
export function currentDraftOf(route: Route | undefined, writing: Writing | null): Writing | undefined {
  if (route?.place !== "write" || route.open !== null || writing?.plan.mutation.draftId != null)
    return undefined;
  return writing ?? undefined;
}
