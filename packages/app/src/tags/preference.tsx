import { createContext, useContext, useMemo, type ReactNode } from "react";
import { tagsEnabledKey, usePersistedChoice } from "@ohmail/app-logic/storage/persisted-ui";
import type { StorageScope } from "@ohmail/app-logic/storage/scope";

const CHOICES = ["on", "off"] as const;

const TagsPreferenceContext = createContext<{ enabled: boolean; setEnabled(enabled: boolean): void }>({
  enabled: true,
  setEnabled: () => {},
});

export function TagsPreference({ scope, children }: { scope: StorageScope; children: ReactNode }) {
  const [value, setValue] = usePersistedChoice(scope === null ? null : tagsEnabledKey(scope), CHOICES, "on");
  const preference = useMemo(
    () => ({ enabled: value === "on", setEnabled: (enabled: boolean) => setValue(enabled ? "on" : "off") }),
    [value, setValue],
  );
  return <TagsPreferenceContext.Provider value={preference}>{children}</TagsPreferenceContext.Provider>;
}

export const useTagsPreference = () => useContext(TagsPreferenceContext);
