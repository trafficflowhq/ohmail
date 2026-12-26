import type { ReactNode } from "react";
import { trashInSidebarKey } from "@ohmail/app-logic/storage/persisted-ui";
import type { StorageScope } from "@ohmail/app-logic/storage/scope";
import { KeptPlaces } from "../frame/kept-places.js";
import { accountSwitch } from "./account-switch.js";

/** Whether Trash stands in the sidebar while it is not open. A phone has it under More whatever is chosen. */
const trash = accountSwitch("trashInSidebar", trashInSidebarKey, false);
export const useTrashInSidebar = trash.use;

const KEPT: ReadonlySet<string> = new Set(["trash"]);
const NONE: ReadonlySet<string> = new Set();

function TellTheFrame({ children }: { children: ReactNode }) {
  return <KeptPlaces.Provider value={useTrashInSidebar().on ? KEPT : NONE}>{children}</KeptPlaces.Provider>;
}

export function TrashInSidebar({ scope, children }: { scope: StorageScope; children: ReactNode }) {
  return (
    <trash.Provider scope={scope}>
      <TellTheFrame>{children}</TellTheFrame>
    </trash.Provider>
  );
}
