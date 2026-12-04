import { FolderOpsService } from "@trafficflow/services/mail";

/** The local desktop's folder mutations. The embedded phone keeps this service unconfigured. */
export function localFolderOps(): FolderOpsService | undefined {
  return new FolderOpsService();
}
