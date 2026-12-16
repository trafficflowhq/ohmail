import { and, count, eq, gte, lt, or, sql } from "drizzle-orm";
import type { AiFunction, MonthlyAiUsage } from "@ohmail/wire";
import { fencedAccountWrite } from "./erasure-fence.js";
import { auditLog } from "./schema-mail.js";
import { auditAction } from "./staff-channels.js";
import { dialectOf } from "./dialect/index.js";
import type { Tx } from "./change-log.js";
import type { SpendAction } from "./ledger-source.js";

const functions = {
  action: true, actionStreams: true, actionScreened: true, screener: true, classify_ingest: true, draft: true, workflow: true, propose: true,
} satisfies Record<SpendAction | AiFunction, boolean>;

/** A completed unmetered operation. No message, sender, provider or prompt is retained. */
export async function recordAiUse(db: Tx, accountId: string, feature: AiFunction): Promise<void> {
  try {
    if (dialectOf(db) !== "pg") return;
    await fencedAccountWrite(db, { accountId }, async (tx) => {
      await tx.insert(auditLog).values({ accountId, action: auditAction("ai_use"), payload: { feature } });
    });
  } catch {
    // A missing statistic must never turn a completed model call into a retry.
  }
}

export async function monthlyAiUses(db: Tx, accountId: string, now: Date): Promise<MonthlyAiUsage["amounts"]> {
  const month = now.getUTCMonth();
  const year = now.getUTCFullYear();
  // The workflow step is already the durable, once-only record of a stored draft.
  const feature = sql<AiFunction>`case when ${auditLog.action} = 'workflow_step' then 'workflow'
    else ${auditLog.payload} ->> 'feature' end`;
  const rows = await db.select({ feature, uses: count() }).from(auditLog).where(and(
    eq(auditLog.accountId, accountId),
    or(eq(auditLog.action, "ai_use"), and(eq(auditLog.action, "workflow_step"),
      sql`${auditLog.payload} ->> 'unmeteredDraft' = 'true'`)),
    gte(auditLog.createdAt, new Date(Date.UTC(year, month))),
    lt(auditLog.createdAt, new Date(Date.UTC(year, month + 1))),
  )).groupBy(feature);
  return Object.fromEntries(rows.filter(r => Object.hasOwn(functions, r.feature)).map(r => [r.feature, r.uses]));
}

export function readAiSpend(value: unknown): MonthlyAiUsage | undefined {
  if (!value || typeof value !== "object") return;
  const { amounts, setup, since, renewsAt } = value as Record<string, unknown>;
  if (!amounts || typeof amounts !== "object" || Array.isArray(amounts)) return;
  const valid = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
  if (!valid(setup) || Object.entries(amounts).some(([k, n]) => !Object.hasOwn(functions, k) || !valid(n))) return;
  return {
    metered: true, amounts, setup,
    ...(typeof since === "string" && Number.isFinite(Date.parse(since)) ? { since } : {}),
    ...(typeof renewsAt === "string" && Number.isFinite(Date.parse(renewsAt)) ? { renewsAt } : {}),
  };
}
