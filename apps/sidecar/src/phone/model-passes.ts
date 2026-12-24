/**
 * THE TWO PASSES THAT ASK A MODEL, NOT IN THIS BUILD — substituted for the organizer's
 * `screener-auto-suggest` and `needs-action-pass`. A phone has no model (`./ai-provider.ts`): its
 * `classifierForCycle` answers `undefined`, and `engine-account-passes.ts` returns on that before
 * either pass. Unreachable, so each refuses by name. About 55 KB stay out, with their prompts.
 */
const refuse = (pass: string): never => {
  throw new Error(`the phone engine asks no model: ${pass}() was called`);
};

export async function screenerAutoSuggestPass(): Promise<never> {
  return refuse("screenerAutoSuggestPass");
}

export async function needsActionPass(): Promise<never> {
  return refuse("needsActionPass");
}
