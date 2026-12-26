import { rules } from "@trafficflow/db";
import { describe, expect, it, vi } from "vitest";
import type { ServiceContext } from "../src/context.js";
import { ruleRowToDTO } from "../src/dto/materialize.js";
import { RulesService } from "../src/rules-service.js";

type RuleRow = typeof rules.$inferSelect;

const ACCOUNT = "acct-one";
const AT = new Date("2026-01-05T10:00:00.000Z");

/** Six manual domain rows in ascending id; even indices carry the ohmail mark. */
function rowAt(i: number): RuleRow {
  return {
    id: `rule-${i}`,
    accountId: ACCOUNT,
    kind: "domain",
    match: `site-${i}.example`,
    destination: i % 2 === 0 ? "ohmail/News" : "ohmail/Screener",
    priority: i,
    provenance: "manual",
    enabled: i % 2 === 0,
    createdAt: AT,
    updatedAt: AT,
    hits: i,
    lastHitAt: null,
    demotions: 0,
    retroRequestedAt: null,
    retroDoneAt: null,
    retroCursor: null,
    retroMoved: 0,
    subjectContains: null,
    bodyContains: null,
    releaseHeldAt: null,
    // A person's stamp on the first and fourth rows ends their ohmail reading.
    personDecidedAt: i === 0 || i === 3 ? AT : null,
    settledPressAt: null,
    refileFrom: null,
    refileAt: null,
    byOhmail: i % 2 === 0,
    admittedThreadId: null,
    routeUpdatedAt: null,
  };
}

const SIX = [0, 1, 2, 3, 4, 5].map(rowAt);

/**
 * A fluent fake handle: a projection select answers ids in order, a full select answers the
 * ordered rows, and the old per-row limit(1) route answers successive full rows in the same order.
 */
function fakeCtx(rows: readonly RuleRow[]): { ctx: ServiceContext; select: ReturnType<typeof vi.fn> } {
  const projectedIds = rows.map((r) => ({ id: r.id }));
  let limitAt = 0;
  const select = vi.fn((...fields: unknown[]) => {
    const projected = fields.length > 0;
    return {
      from: () => ({
        where: () => ({
          orderBy: async () => (projected ? projectedIds : rows),
          limit: async () => (limitAt < rows.length ? [rows[limitAt++]] : []),
        }),
      }),
    };
  });
  const ctx = {
    db: { select },
    accountId: ACCOUNT,
    userId: null,
    now: () => AT,
    requestId: "req-one",
  } as unknown as ServiceContext;
  return { ctx, select };
}

describe("the rules list reads the roster once", () => {
  it("answers every row from a single select, in id order", async () => {
    const { ctx, select } = fakeCtx(SIX);
    const out = await new RulesService().list(ctx);
    expect(select, "one roster read, not one per row").toHaveBeenCalledTimes(1);
    expect(out).toEqual(SIX.map((r, i) => ruleRowToDTO(r, i === 2 || i === 4)));
  });

  it("answers an empty roster with an empty list and one select", async () => {
    const { ctx, select } = fakeCtx([]);
    expect(await new RulesService().list(ctx)).toEqual([]);
    expect(select, "an empty roster still costs one read").toHaveBeenCalledTimes(1);
  });
});