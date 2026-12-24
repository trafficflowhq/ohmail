import { aiChoiceOver } from "@ohmail/app/settings/ai";
import { aiSettings } from "../../api-client";
import { SELF_HOST_BUILD, serverHello } from "../../hello";

let held: { owner: string | undefined; choice: ReturnType<typeof aiChoiceOver> } | null = null;

/** One account's AI switch for the page's life, shared by the Settings menu's line and the pane. */
export function aiChoiceOf(owner: string | undefined): ReturnType<typeof aiChoiceOver> {
  if (held?.owner !== owner) held = null;
  held ??= {
    owner,
    choice: aiChoiceOver({
      read: async () => (await aiSettings.get(owner)).aiEnabled,
      set: async (next) => (await aiSettings.set(next, owner)).aiEnabled,
      model: async () => SELF_HOST_BUILD ? (await serverHello())?.features.ai ?? null : null,
    }),
  };
  return held.choice;
}
