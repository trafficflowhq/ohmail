import { eq, sql } from "drizzle-orm";
import { changeLog, sessions } from "@trafficflow/db";
import type { Db } from "@trafficflow/services/mail";

interface Baseline {
  sessionId: string;
  verifiedAt: Date | null;
  current: () => boolean;
  head?: Awaited<ReturnType<typeof readSeqAndSession>>;
}

export const waitReads = new WeakMap<Request, Baseline>();

export function waitBaseline(req: Request, sessionId: string): Baseline | undefined {
  const read = waitReads.get(req);
  return read?.sessionId === sessionId ? read : undefined;
}

/**
 * One statement per read. No connection is held between reads.
 * the account's highest `change_log` seq, and whether the admitted session is live — its row
 * present, this account's, `revoked_at` null. Never `access_expires_at`: a refresh rotation updates
 * this same row. Live is a boolean `true` or the integer 1 (SQLite's `exists`); anything else is
 * not live. The subquery is a nested fragment so its columns render qualified: drizzle strips the
 * table from a column at the top of a single-table select's field.
 */
export async function readSeqAndSession(
  db: Db, accountId: string, sessionId: string,
): Promise<{ seq: bigint; live: boolean }> {
  const sessionLive = sql`exists (select 1 from ${sessions} where ${sessions.id} = ${sessionId} and ${sessions.accountId} = ${accountId} and ${sessions.revokedAt} is null)`;
  const rows = await db.select({
    max: sql<string | null>`max(${changeLog.seq})`,
    live: sql<boolean | number>`${sessionLive}`,
  }).from(changeLog).where(eq(changeLog.accountId, accountId));
  const m = rows[0]?.max;
  const v = rows[0]?.live;
  return { seq: m == null ? 0n : BigInt(m), live: v === true || v === 1 };
}
