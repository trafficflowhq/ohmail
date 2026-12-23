/**
 * DRAFTS A MODEL WRITES AND LETTERS SENT AT AN APPOINTMENT, NOT IN THIS BUILD — substituted where the
 * `@trafficflow/services/mail` entry names the two modules. A phone has no model (`./ai-provider.ts`): both draft
 * routes ask for the drafter first and answer 503 `drafter_unconfigured` before they reach the service. A phone keeps
 * no appointments (`composition-passes.ts`), so the pass that sends them is never entered. Each refuses by name.
 * About 40 KB stay out.
 */
export const draftingService: object = new Proxy({}, {
  get: (_none, name) => async () => {
    throw new Error(`a phone has no model to write a draft: ${String(name)}() was called`);
  },
});

export async function runScheduledSendPass(): Promise<never> {
  throw new Error("a phone keeps no appointments: runScheduledSendPass() was called");
}
