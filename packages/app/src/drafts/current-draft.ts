import { quickTerms } from "@ohmail/app-logic/lists/quick-find";
import type { Route } from "../frame/contract.js";
import type { Writing } from "../write/ports.js";
import { draftMatches } from "./DraftsAbove.js";

/** Write shows one provisional row until its editor has a saved draft. */
export function currentDraftOf(route: Route | undefined, writing: Writing | null): Writing | undefined {
  if (route?.place !== "write" || route.open !== null || writing?.plan.mutation.draftId != null)
    return undefined;
  return writing ?? undefined;
}

/**
 * The editor's own row stands whatever the field holds. It counts as found only where the words find what the editor
 * holds now, never because it is open.
 */
export function missedEditorRow(writing: Writing | null, shown: boolean, words: string): boolean {
  const terms = quickTerms(words);
  if (writing === null || !shown || terms.length === 0) return false;
  const { compose, plan } = writing;
  const people = [...plan.addresses, ...plan.cc.addresses, ...plan.bcc.addresses];
  return !draftMatches(terms, { subject: compose.subject, body: compose.body, people });
}
