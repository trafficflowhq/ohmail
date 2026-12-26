import { trashInSidebarKey } from "@ohmail/app-logic/storage/persisted-ui";
import { accountSwitch } from "./account-switch.js";

/** Whether Trash stands in the sidebar while it is not open. A phone has it under More whatever is chosen. */
const trash = accountSwitch("trashInSidebar", trashInSidebarKey, false);

export const TrashInSidebar = trash.Provider;
export const useTrashInSidebar = trash.use;
