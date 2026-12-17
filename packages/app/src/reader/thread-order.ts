import { useState } from "react";
import { useAccountDisplay } from "../mail-state/account-display.js";
import { localStorageDoor } from "@ohmail/app-logic/storage/durable";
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
  const order: ThreadOrder = shared === "top" || shared === "bottom" ? shared : readThreadOrder(scope);
  return [
    order,
    (value: ThreadOrder) => {
      if (preferences) preferences.change({ member: "threadOrder", mode: "edit", action: "set", value });
      else {
        writeThreadOrder(scope, value);
        show((revision) => revision + 1);
      }
    },
  ] as const;
}
