import { createContext, useContext, useMemo, type ReactNode } from "react";
import { usePersistedChoice } from "@ohmail/app-logic/storage/persisted-ui";
import type { StorageScope } from "@ohmail/app-logic/storage/scope";
import { useAccountDisplay } from "./account-display.js";

const CHOICES = ["on", "off"] as const;

export interface Switch {
  readonly on: boolean;
  set(on: boolean): void;
}

/**
 * A YES OR NO OF THE ACCOUNT'S, held once for the page: the account's own answer wherever it keeps one, so every
 * device follows it, else this device's for this account. `standard` is what stands until somebody chooses.
 */
export function accountSwitch(
  member: "tagsEnabled" | "trashInSidebar",
  keyOf: (scope: NonNullable<StorageScope>) => string,
  standard: boolean,
) {
  const Held = createContext<Switch>({ on: standard, set: () => {} });
  function Provider({ scope, children }: { scope: StorageScope; children: ReactNode }) {
    const [value, setValue] = usePersistedChoice(
      scope === null ? null : keyOf(scope),
      CHOICES,
      standard ? "on" : "off",
    );
    const preferences = useAccountDisplay();
    const shared = preferences?.values[member];
    const change = preferences?.change;
    const held = useMemo(
      () => ({
        on: typeof shared === "boolean" ? shared : value === "on",
        set(on: boolean) {
          if (change) change({ member, action: "set", mode: "edit", value: on });
          else setValue(on ? "on" : "off");
        },
      }),
      [shared, change, value, setValue],
    );
    return <Held.Provider value={held}>{children}</Held.Provider>;
  }
  return { Provider, use: (): Switch => useContext(Held) };
}
