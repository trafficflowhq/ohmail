/** Settings › AI: the account's off switch. A shell's hook steps {@link aiStep} through an {@link AiDoor}. */
export { aiCreditsOf, type AiCredits } from "./budget.js";
import { lazyView } from "../../frame/lazy-view.js";
export type { AiPaneProps } from "./AiPane.js";
export const AiPane = lazyView(() => import("./AiPane.js").then((m) => ({ default: m.AiPane })));
export { CreditLines, useAiBudgetSummary, useCreditWords, type CreditWords } from "./credit-words.js";
export { AI_START, aiStep, type AiDoor, type AiEvent, type AiModel, type AiState } from "./model.js";
export { aiStates, type AiPaneState, type AiStateWords } from "./states.js";
export { useAiSummary } from "./summary.js";
export { aiChoiceOver, useAiChoiceSummary } from "./choice.js";
export { AI_NAMESPACE } from "./namespace.js";
export { useAiDoor } from "./use-ai-door.js";
