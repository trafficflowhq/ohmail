import { and, asc, desc, eq, inArray, isNotNull, isNull, sql, type SQL } from "drizzle-orm";
import { ACCOUNT_RULE_KEY_LOCK_CLASS, rules as rulesTbl } from "./schema-mail.js";
import { recordRuleDelta, ruleDelta, type ChangeInput, type LedgerTx, type Tx } from "./change-log.js";
import { dialect } from "./dialect/index.js";
import { ruleMatchKeySql, sharedProviderAllowRefusal } from "./rule-match-sql.js";
import { clearRuleRemovals } from "./rule-removals.js";

/**
 * ONE RULE PER FOUR-FIELD KEY — the key lookup and the converge every rules writer goes through.
 * A leaf below `request-apply.ts` and `screener-apply.ts`, importing nothing back from either (the
 * key's type lives here for that reason), so the Screener's decision and the organizer's apply share
 * one door without an import cycle between the modules.
 */

const ledger = (tx: Tx): LedgerTx => tx as unknown as LedgerTx;

/** What identifies one rule on the wire: four fields, two of them nullable (`request-apply.ts`'s header). */
export interface RuleKey {
  kind: string;
  match: string;
  subjectContains: string | null;
  bodyContains: string | null;
}

/**
 * What a key lookup reads back: the row's identity, and EVERY column a request could write.
 *
 * The state columns are here so the drain can compare rather than assume. A column named by
 * `RULE_CREATE_STATE` (request-apply.ts) and missing from the select would compare against `undefined`, decide
 * "differs" on every replay and rewrite the row for ever — the census refuses that pairing.
 */
export interface FoundRule {
  id: string;
  destination: string;
  priority: number;
  enabled: boolean;
  subjectContains: string | null;
  bodyContains: string | null;
  /** Never a request's to write; read so a person's press can make an inferred rule theirs. */
  provenance: string;
  /** When this row was last written, also used by the reader press ordering. */
  updatedAt: Date | null;
  routeUpdatedAt: Date | null;
  /** A person's Screener decision stamped it: the unsubscribe pass's licence, kept once given. */
  personDecidedAt: Date | null;
  byOhmail: boolean | null;
}

/**
 * EVERY ROW UNDER THE FOUR-FIELD KEY, the acting twin first. The match is compared key to key
 * (`ruleMatchKeySql` against the key the validator made), so a row `POST /rules` stored padded or
 * re-cased is found. Within one key the order is core's `compareTwins`: on before paused (the
 * router never runs a paused rule), then priority, effect, provenance and id — the first row is
 * the one the router runs. A parity test holds this SQL to that function.
 */
export async function findRulesByKey(
  tx: Tx, accountId: string, key: RuleKey, opts: { lock?: boolean } = {},
): Promise<FoundRule[]> {
  const q = tx.select({
    id: rulesTbl.id, destination: rulesTbl.destination,
    priority: rulesTbl.priority, enabled: rulesTbl.enabled,
    subjectContains: rulesTbl.subjectContains, bodyContains: rulesTbl.bodyContains,
    provenance: rulesTbl.provenance, updatedAt: rulesTbl.updatedAt, personDecidedAt: rulesTbl.personDecidedAt,
    byOhmail: rulesTbl.byOhmail, routeUpdatedAt: rulesTbl.routeUpdatedAt,
  })
    .from(rulesTbl)
    .where(and(
      eq(rulesTbl.accountId, accountId),
      eq(rulesTbl.kind, key.kind),
      sql`${ruleMatchKeySql(rulesTbl.match)} = ${key.match}`,
      key.subjectContains === null ? isNull(rulesTbl.subjectContains) : eq(rulesTbl.subjectContains, key.subjectContains),
      key.bodyContains === null ? isNull(rulesTbl.bodyContains) : eq(rulesTbl.bodyContains, key.bodyContains),
    ))
    .orderBy(
      desc(rulesTbl.enabled),
      desc(rulesTbl.priority),
      sql`case when ${rulesTbl.destination} in ('ohmail/Screener', 'ohmail/Screened', 'ohmail/Quarantine') then 0 else 1 end`,
      sql`case ${rulesTbl.provenance} when 'manual' then 0 when 'migrated' then 1 when 'promoted' then 2 when 'seeded-from-sent' then 3 else 4 end`,
      asc(rulesTbl.id),
    );
  // The belt reads to decide a write: the rows are held, so a local write in flight is read once committed.
  return opts.lock ? dialect(tx).forUpdate(q) : q;
}

/** The twins the acting row collapses: deleted in the caller's transaction, one delta each. */
async function deleteTwins(tx: Tx, accountId: string, twins: readonly FoundRule[]): Promise<bigint[]> {
  if (twins.length === 0) return [];
  const ids = twins.map((t) => t.id);
  await tx.delete(rulesTbl).where(and(eq(rulesTbl.accountId, accountId), inArray(rulesTbl.id, ids)));
  return recordRuleDelta(ledger(tx), accountId, ids, "delete");
}

/**
 * THE ACCOUNT'S RULE-KEY LOCK, the one statement every rules writer opens with: after the account
 * fence and any `account_settings` row, before the first `rules` statement and before any mailbox
 * row lock. A transaction-scoped advisory lock, so a second take in one transaction is free.
 */
export async function lockAccountRuleKeys(tx: Tx, accountId: string): Promise<void> {
  await dialect(tx).advisoryLock(tx, ACCOUNT_RULE_KEY_LOCK_CLASS, accountId);
}

/** Move consent provenance without changing the edit stamp that Undo checks. */
export async function repointThreadAdmissions(tx: Tx, accountId: string, ids: string[], target: string) {
  await lockAccountRuleKeys(tx, accountId);
  const admitted = await tx.update(rulesTbl).set({ admittedThreadId: target })
    .where(and(eq(rulesTbl.accountId, accountId), inArray(rulesTbl.admittedThreadId, ids)))
    .returning({ id: rulesTbl.id });
  return admitted.map(row => ruleDelta(accountId, row.id, "update"));
}

/**
 * RULES REMOVED BY ID, for a writer that already chose the rows (the retirement of what the act on
 * suggestions let in): the rule-key lock, then the rows still there, one `delete` delta each.
 * Returns the ids actually removed.
 */
export async function deleteRulesById(tx: Tx, accountId: string, ids: readonly string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  await lockAccountRuleKeys(tx, accountId);
  const gone = await tx.delete(rulesTbl)
    .where(and(eq(rulesTbl.accountId, accountId), inArray(rulesTbl.id, [...ids])))
    .returning({ id: rulesTbl.id });
  if (gone.length > 0) await recordRuleDelta(ledger(tx), accountId, gone.map((r) => r.id), "delete");
  return gone.map((r) => r.id);
}

/** Retire a sole, unchanged thread-admission rule. The caller appends its delta with the Undo moves. */
export async function deleteUntouchedThreadAdmissionRule(
  tx: Tx,
  accountId: string,
  id: string,
  address: string,
): Promise<ChangeInput | undefined> {
  await lockAccountRuleKeys(tx, accountId);
  const existing = await tx
    .select({ id: rulesTbl.id })
    .from(rulesTbl)
    .where(
      and(
        eq(rulesTbl.accountId, accountId),
        eq(rulesTbl.kind, "sender"),
        eq(ruleMatchKeySql(rulesTbl.match), address),
      ),
    )
    .limit(2);
  if (existing.length !== 1 || existing[0]!.id !== id) return undefined;
  const [removed] = await tx
    .delete(rulesTbl)
    .where(
      and(
        eq(rulesTbl.accountId, accountId),
        eq(rulesTbl.id, id),
        isNotNull(rulesTbl.admittedThreadId),
        isNull(rulesTbl.personDecidedAt),
        eq(rulesTbl.createdAt, rulesTbl.updatedAt),
      ),
    )
    .returning({ id: rulesTbl.id });
  return removed === undefined ? undefined : ruleDelta(accountId, removed.id, "delete");
}

/** What {@link convergeRuleKey} left under a key: the one row, the rows it deleted, their deltas. */
export interface ConvergedKey {
  /** The row that stays: the one asked for, else the acting row; `null` when the key has none or the asked-for id is not under it. */
  survivor: FoundRule | null;
  /** The row the router ran BEFORE the converge (the first under `findRulesByKey`'s order). */
  acting: FoundRule | null;
  /** Every other row under the key, deleted here, in the key's order. */
  collapsed: FoundRule[];
  /** One `delete` seq per collapsed row, in order; empty when none went. */
  twinSeqs: bigint[];
  lastSeq: bigint | null;
}

/**
 * ONE ROW PER FOUR-FIELD KEY, the primitive every rules writer converges through. Takes the
 * account's rule-key lock first (re-entrant per transaction), reads every row under the key,
 * acting first, and deletes all but the survivor with one `delete` delta each. `survivor` absent
 * keeps the ACTING row; given, that id, and nothing is deleted when it is not under the key.
 * `incoming` names a row about to MOVE into the key: every row there goes, and none survives.
 */
export async function convergeRuleKey(
  tx: Tx, input: { accountId: string; key: RuleKey; survivor?: string; incoming?: string },
): Promise<ConvergedKey> {
  const { accountId, key } = input;
  await lockAccountRuleKeys(tx, accountId);
  const rows = await findRulesByKey(tx, accountId, key);
  const acting = rows[0] ?? null;
  if (input.incoming !== undefined) {
    const collapsed = rows.filter((r) => r.id !== input.incoming);
    const twinSeqs = await deleteTwins(tx, accountId, collapsed);
    return { survivor: null, acting, collapsed, twinSeqs, lastSeq: twinSeqs[twinSeqs.length - 1] ?? null };
  }
  const survivor = input.survivor === undefined ? acting : rows.find((r) => r.id === input.survivor) ?? null;
  if (survivor === null) return { survivor: null, acting, collapsed: [], twinSeqs: [], lastSeq: null };
  const collapsed = rows.filter((r) => r.id !== survivor.id);
  const twinSeqs = await deleteTwins(tx, accountId, collapsed);
  return { survivor, acting, collapsed, twinSeqs, lastSeq: twinSeqs[twinSeqs.length - 1] ?? null };
}

/** A `rules` write under a key, minus the key columns {@link writeRuleUnderKey} owns. */
export type RuleRowWrite = Omit<Partial<typeof rulesTbl.$inferInsert>, "id" | "accountId" | "kind" | "match" | "subjectContains" | "bodyContains" | "retroDoneAt">
  & { retroDoneAt?: Date | null | SQL };

/** What {@link writeRuleUnderKey} did under the key. `lastSeq` is the last delta it recorded, if any. */
export interface KeyWriteResult {
  /** `refused`: the write would let everyone at a shared provider through; nothing was written. */
  op: "create" | "update" | "unchanged" | "skipped" | "refused";
  /** The one row under the key afterwards; `null` only when the write was skipped. */
  ruleId: string | null;
  lastSeq: bigint | null;
  /** The row the router ran before the write, and the rows collapsed into the survivor. */
  acting: FoundRule | null;
  collapsed: FoundRule[];
}

/**
 * THE ONE WRITER FOR A DOOR THAT NAMES A SENDER, NOT A ROW (the Screener's decision, "Not junk,
 * always allow", the HEY import): converge the key onto its ACTING row, then write that row's
 * difference (`diff`, empty = unchanged, no delta) or insert `insert` where the key has none.
 * `skip` writes nothing at all over a key that has any row; `onlyOver` writes only where every row
 * under the key, paused included, is the door's own (anything else there is a decision, and
 * nothing is written or collapsed). Deltas: the twin deletes, then the row's own.
 */
export async function writeRuleUnderKey(tx: Tx, input: {
  accountId: string; key: RuleKey; now: Date;
  /** The stored spelling of `match` for an insert; the lookup always compares `key.match`. */
  match?: string;
  overExisting: "converge" | "skip" | { onlyOver: (row: FoundRule) => boolean };
  diff: (survivor: FoundRule) => RuleRowWrite;
  /** `retroRequestedAt` is required: every door states whether the backlog was asked for. */
  insert: RuleRowWrite & { destination: string; retroRequestedAt: Date | null };
}): Promise<KeyWriteResult> {
  const { accountId, key, now } = input;
  await lockAccountRuleKeys(tx, accountId);
  const over = input.overExisting;
  // Read up front only where something below asks: a skip decision, or the door on a domain key.
  const rows = over !== "converge" || key.kind === "domain" ? await findRulesByKey(tx, accountId, key) : [];
  if (over !== "converge") {
    const decided = over === "skip" ? rows.length > 0 : rows.some((r) => !over.onlyOver(r));
    if (decided) return { op: "skipped", ruleId: null, lastSeq: null, acting: rows[0] ?? null, collapsed: [] };
  }
  /* THE DOOR, asked of the row as it would stand and before anything is written: a rule ON and
     letting everyone at a shared provider through admits nobody (`sharedProviderAllowRefusal`). The
     acting row is the survivor the converge below keeps; a diff that moves neither the destination
     nor the switch leaves an existing row as it is. Asked of domain keys only: a sender key is
     never refused, and its door's `diff` is not asked twice. */
  if (key.kind === "domain") {
    const refused = (destination: string, enabled: boolean): boolean =>
      enabled && sharedProviderAllowRefusal({ kind: key.kind, match: key.match, destination }) !== null;
    const acting = rows[0];
    const planned = acting ? input.diff(acting) : null;
    if (acting && planned !== null
      ? (planned.destination !== undefined || planned.enabled === true)
        && refused(planned.destination ?? acting.destination, planned.enabled ?? acting.enabled)
      : refused(input.insert.destination, input.insert.enabled ?? true)) {
      return { op: "refused", ruleId: null, lastSeq: null, acting: acting ?? null, collapsed: [] };
    }
  }
  const c = await convergeRuleKey(tx, { accountId, key });
  if (c.survivor) {
    const diff = input.diff(c.survivor);
    if (Object.keys(diff).length === 0) {
      return { op: "unchanged", ruleId: c.survivor.id, lastSeq: c.lastSeq, acting: c.acting, collapsed: c.collapsed };
    }
    const routeChanged = (diff.destination !== undefined && diff.destination !== c.survivor.destination)
      || (diff.enabled === true && !c.survivor.enabled)
      || (diff.provenance === "manual" && c.survivor.provenance !== "manual")
      || (diff.byOhmail !== undefined && diff.byOhmail !== true && c.survivor.byOhmail === true)
      || (diff.personDecidedAt != null && c.survivor.personDecidedAt === null);
    const routeUpdatedAt = routeChanged ? now : c.survivor.routeUpdatedAt ?? c.survivor.updatedAt;
    await tx.update(rulesTbl).set({ ...diff, routeUpdatedAt, updatedAt: now })
      .where(and(eq(rulesTbl.id, c.survivor.id), eq(rulesTbl.accountId, accountId)));
    const lastSeq = (await recordRuleDelta(ledger(tx), accountId, [c.survivor.id], "update"))[0]!;
    return { op: "update", ruleId: c.survivor.id, lastSeq, acting: c.acting, collapsed: c.collapsed };
  }
  const [row] = await tx.insert(rulesTbl).values({
    updatedAt: now, routeUpdatedAt: now, ...input.insert, retroRequestedAt: input.insert.retroRequestedAt,
    accountId, kind: key.kind, match: input.match ?? key.match,
    subjectContains: key.subjectContains, bodyContains: key.bodyContains,
  }).returning({ id: rulesTbl.id });
  // Made again under its key: the key's recorded removal ends here.
  await clearRuleRemovals(tx, accountId, [key]);
  const lastSeq = (await recordRuleDelta(ledger(tx), accountId, [row!.id], "create"))[0]!;
  return { op: "create", ruleId: row!.id, lastSeq, acting: null, collapsed: [] };
}

/** The Rules order's provenance rank (`rule-order.ts` PROVENANCE_RANK): lower ranks first. */
const PROVENANCE_ORDER: readonly string[] = ["manual", "migrated", "promoted", "seeded-from-sent"];

/**
 * A door's inferred write over an existing row keeps the better-ranked provenance: `manual` and
 * `migrated` stay, `seeded-from-sent` (or an unknown value) becomes `inferred`. Never `manual`.
 */
export function keptProvenance(own: string, inferred: "promoted"): string {
  const a = PROVENANCE_ORDER.indexOf(own);
  const b = PROVENANCE_ORDER.indexOf(inferred);
  return a !== -1 && a < b ? own : inferred;
}

/**
 * `retro_done_at` for a press that moves a rule's routing without asking for past mail: a walk still
 * owed ends now, so what it has not filed stays where it is; a finished or never-asked one keeps its value.
 */
export function endOwedWalk(tx: unknown, now: Date): SQL {
  return sql`case when ${rulesTbl.retroRequestedAt} is not null and ${rulesTbl.retroDoneAt} is null
    then ${dialect(tx).ts(now)} else ${rulesTbl.retroDoneAt} end`;
}

/** The columns {@link isRefileRun} and {@link pendingRefileFrom} read off a rule row. */
export interface RefileState {
  refileFrom: string | null;
  refileAt: Date | null;
  retroRequestedAt: Date | null;
  retroDoneAt: Date | null;
  retroMoved: number;
  retroCursor: string | null;
}

/**
 * The walk's PARKED fence (`rule-retro.ts#parkedFence`): finished for the mailboxes this install
 * organizes while a live one is outside it. Owed still, and stamped never, until a promotion.
 */
export const PARKED_FENCE_PREFIX = "ffffffff-ffff-ffff-";

export function isParkedFence(cursor: string | null): boolean {
  return cursor !== null && cursor.toLowerCase().startsWith(PARKED_FENCE_PREFIX);
}

/**
 * IS THE WALK OWED BY THIS RULE A RULES-PAGE CHANGE'S RE-FILING? The Change writes `refile_at` and
 * `retro_requested_at` from one instant; every other writer that starts a walk moves only the
 * second, so the two part company and the walk is the whole backlog again (`isReleaseRun`'s pattern).
 */
export function isRefileRun(row: Pick<RefileState, "refileAt" | "retroRequestedAt">): boolean {
  return row.refileAt != null && row.retroRequestedAt != null
    && row.refileAt.getTime() === row.retroRequestedAt.getTime();
}

/**
 * The place a re-filing still WAITING takes mail from: nothing moved, nothing finished, not parked;
 * else null. It ends with the walk's first move or its park, never later: a walk parked behind a
 * mailbox only read here is never stamped, and a later Change must take the place the rule files
 * now. The page and the stamp that end it file a rule delta (`rule-retro.ts`).
 */
export function pendingRefileFrom(row: RefileState): string | null {
  return isRefileRun(row) && row.retroDoneAt === null && row.retroMoved === 0 && !isParkedFence(row.retroCursor)
    ? row.refileFrom : null;
}

/** A Rules-page re-filing is owed (waiting, under way, or parked). */
export function refileOwed(row: Pick<RefileState, "refileAt" | "retroRequestedAt" | "retroDoneAt">): boolean {
  return row.retroDoneAt === null && isRefileRun(row);
}

/** A walk still owed that is not a re-filing (`RuleDTO.retro.from` null): a Change takes it whole. */
export function owesWholeWalk(row: Pick<RefileState, "refileAt" | "retroRequestedAt" | "retroDoneAt">): boolean {
  return row.retroRequestedAt !== null && row.retroDoneAt === null && !isRefileRun(row);
}
