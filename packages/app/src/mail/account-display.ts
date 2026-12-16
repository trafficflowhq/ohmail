import { useContext } from "react";
import { ConsentContext, type ConsentRow } from "@ohmail/app-logic/consent";
import { UI_KEYS, usePersistedFlag } from "@ohmail/app-logic/storage/persisted-ui";

export function useAccountDisplay(): ConsentRow["preferences"] | undefined {
  return useContext(ConsentContext)?.preferences;
}

/** Unscoped disclosures only supply a fallback until this account states a choice. */
export function useRailDisclosure(member: "tagsOpen" | "foldersOpen") {
  const [local, store] = usePersistedFlag(UI_KEYS[member], member === "foldersOpen");
  const preferences = useAccountDisplay();
  const value = preferences?.values[member];
  return [
    typeof value === "boolean" ? value : local,
    (next: boolean) => {
      if (preferences) preferences.change({ member, action: "set", mode: "edit", value: next });
      else store(next);
    },
  ] as const;
}
