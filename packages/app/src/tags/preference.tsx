import { tagsEnabledKey } from "@ohmail/app-logic/storage/persisted-ui";
import { accountSwitch } from "../mail-state/account-switch.js";

const tags = accountSwitch("tagsEnabled", tagsEnabledKey, true);

export const TagsPreference = tags.Provider;

export function useTagsPreference(): { enabled: boolean; setEnabled(enabled: boolean): void } {
  const { on, set } = tags.use();
  return { enabled: on, setEnabled: set };
}
