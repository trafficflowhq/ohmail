import { useCallback, useEffect, useState } from "react";
import { useAccountDisplay } from "../mail-state/account-display.js";
import { localStorageDoor, onLocalStorageChanged } from "@ohmail/app-logic/storage/durable";
import { watchClockRestore } from "@ohmail/app-logic/session/day-clock";
import { threadOrderKey } from "@ohmail/app-logic/storage/persisted-ui";
import type { StorageScope } from "@ohmail/app-logic/storage/scope";

export type ThreadOrder = "bottom" | "top";

const storage = localStorageDoor("reader.subject");

/** The device's own order: only `useThreadOrder` reads it, under the account's preference. */
function readThreadOrder(scope: StorageScope): ThreadOrder {
  return storage.get(threadOrderKey(scope)) === "top" ? "top" : "bottom";
}

export function writeThreadOrder(scope: StorageScope, order: ThreadOrder): void {
  storage.set(threadOrderKey(scope), order);
}

export function useThreadOrder(scope: StorageScope) {
  const preferences = useAccountDisplay();
  const [, show] = useState(0);
  const shared = preferences?.values.threadOrder;
  /** One way to reread the jar: this window's own write and another window's change both use it. */
  const reread = useCallback(() => show((revision) => revision + 1), []);
  useEffect(() => {
    // The account's answer stands above this device's, so no listener while it gives one.
    if (shared === "top" || shared === "bottom") return;
    const stopStorage = onLocalStorageChanged((key) => {
      if (key === threadOrderKey(scope) || key === null) reread();
    });
    /* A tab thawed from the browser cache keeps the order it left with; reread on the way back. */
    const stopWake = watchClockRestore(reread);
    return () => {
      stopStorage();
      stopWake();
    };
  }, [scope, shared, reread]);
  const order: ThreadOrder = shared === "top" || shared === "bottom" ? shared : readThreadOrder(scope);
  return [
    order,
    (value: ThreadOrder) => {
      if (preferences) preferences.change({ member: "threadOrder", mode: "edit", action: "set", value });
      else {
        writeThreadOrder(scope, value);
        reread();
      }
    },
  ] as const;
}
