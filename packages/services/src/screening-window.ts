import { resolveCutline, type ResolvedCutline } from "@trafficflow/db";
import { screeningFacts, type EffectiveScreeningWindow } from "@trafficflow/core/adapters/drizzle-repo";

export { effectiveScreeningWindows, type EffectiveScreeningWindow, type WindowSource } from "@trafficflow/core/adapters/drizzle-repo";

/** The cutline each mailbox is screened by, for the queue's one predicate and its count. */
export function cutlinesOf(windows: ReadonlyMap<string, EffectiveScreeningWindow>, now: Date): Map<string, ResolvedCutline> {
  const out = new Map<string, ResolvedCutline>();
  for (const [id, w] of windows) {
    out.set(id, resolveCutline(screeningFacts(w, now)));
  }
  return out;
}
