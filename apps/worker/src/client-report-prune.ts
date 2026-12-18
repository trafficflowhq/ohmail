import { pruneClientReports } from "@trafficflow/db/cloud";
import type { Tx } from "@trafficflow/db";
import type { Logger } from "@trafficflow/core/mail";

export async function clientReportPrunePass(db: Tx, now: Date, log: Logger): Promise<number> {
  try {
    return await pruneClientReports(db, now);
  } catch {
    log.warn("client_report_prune_failed", {});
    return 0;
  }
}
