import { useText } from "../../text/index.js";
import { AI_NAMESPACE } from "./namespace.js";

/**
 * The AI entry's value in the Settings menu, from what is in memory: nothing while the flag is unknown. A server
 * that has no model says so, as the page does, wherever the switch stands.
 */
export function useAiSummary(
  enabled: boolean | null,
  model: boolean | null = null,
): { readonly value: string } | null {
  const own = useText(AI_NAMESPACE);
  if (model === false) return { value: own("notSetUp") };
  return enabled === null ? null : { value: own(enabled ? "on" : "off") };
}
