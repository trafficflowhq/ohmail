import type { localFolderOps as desktopFolderOps } from "../local-folder-ops.js";

/** The embedded phone keeps the local folder mutation service unconfigured. */
export const localFolderOps: typeof desktopFolderOps = () => undefined;
