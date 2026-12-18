import { eq, sql } from "drizzle-orm";
import type { Tx } from "./change-log.js";
import { accountSettings } from "./schema-mail.js";
import { clientReports as reports } from "./schema-cloud.js";

const hour = 3600000;

/** Already validated at the API boundary. The database independently constrains every dimension. */
type ReportBatch = Pick<typeof reports.$inferInsert, "app" | "surface" | "os" | "version" | "lang"> & {
  events: readonly { k: string; c: string; s: string; t?: string; n: number }[];
};

/** The caller supplies the session-bound handle. Lock the choice until the counters are written. */
export async function storeClientReport(
  db: Tx,
  account: string,
  now: Date,
  batch: ReportBatch,
): Promise<boolean> {
  const bucket = new Date(Math.floor(now.getTime() / hour) * hour);
  const { app, surface, os, version, lang } = batch;
  const rows = new Map<string, typeof reports.$inferInsert>();
  for (const { k: kind, c: code, s: screen, t: timing = "", n: count } of batch.events) {
    const key = [kind, code, screen, timing].join("/");
    const row = rows.get(key);
    if (row) row.count += count;
    else rows.set(key, { bucket, app, surface, os, version, lang, kind, code, screen, timing, count });
  }
  return db.transaction(async (tx) => {
    const [settings] = await tx
      .select({ agreed: accountSettings.faultReportsAt })
      .from(accountSettings)
      .where(eq(accountSettings.accountId, account))
      .for("share");
    if (!settings?.agreed) return false;
    // A consistent lock order even if two devices report the same events in reverse.
    const values = [...rows.keys()].sort().map((key) => rows.get(key)!);
    await tx
      .insert(reports)
      .values(values)
      .onConflictDoUpdate({
        target: [
          reports.bucket,
          reports.app,
          reports.surface,
          reports.os,
          reports.version,
          reports.lang,
          reports.kind,
          reports.code,
          reports.screen,
          reports.timing,
        ],
        set: { count: sql`${reports.count} + excluded.count` },
      });
    return true;
  });
}

export async function pruneClientReports(db: Tx, now: Date) {
  const result = await db.execute(sql`with removed as (
    delete from client_reports where bucket < ${new Date(+now - 35 * 24 * hour).toISOString()}::timestamptz returning 1
  ) select count(*)::int as removed from removed`);
  const rows = Array.isArray(result) ? result : (result as { rows: { removed: number }[] }).rows;
  return Number(rows[0]?.removed);
}

export function dailyClientReports(db: Tx) {
  const day = sql<Date>`date_trunc('day', ${reports.bucket}, 'UTC')`;
  const { app, surface, os, version, lang, kind, code, screen, timing } = reports;
  const dimensions = { app, surface, os, version, lang, kind, code, screen, timing };
  return db
    .select({ day, ...dimensions, count: sql`sum(${reports.count})`.mapWith(Number) })
    .from(reports)
    .groupBy(day, ...Object.values(dimensions))
    .orderBy(day);
}
