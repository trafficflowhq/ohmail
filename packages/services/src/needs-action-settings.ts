import { eq } from "drizzle-orm";
import {
  accounts, readIdempotencyKey, excludeNeedsActionSender, includeNeedsActionSender, readNeedsActionExclusions, readNeedsActionSettings,
  readNeedsActionSince, recentNeedsActionDomains, reopenNeedsAction, resolveNeedsAction, setNeedsAction,
  setNeedsActionScreened, turnNeedsActionOff, undoNeedsActionOff, type NeedsActionReturned, type LedgerTx, type Tx,
} from "@trafficflow/db";
import { canonicalDestination, needsActionExclusionOf, needsActionKeysOf } from "@trafficflow/core/mail";
import type { NeedsActionEdit, NeedsActionView } from "@ohmail/wire";
import { bridgeTx, claimOrLose, withAccountTx, type IdempotencyClaim, type ServiceContext } from "./context.js";
import { IdempotencyRaceLost, ServiceError } from "./errors.js";
import { MessageService } from "./message-service.js";
import { requireUuid } from "./ids.js";

function invalid(): never {
  throw new ServiceError("validation_failed", 400, "Invalid Needs action change");
}

function stampOf(value: unknown): string {
  if (typeof value !== "string" || value.length > 40 || !Number.isFinite(Date.parse(value))) invalid();
  return new Date(value).toISOString();
}

/** An edit as checked: a removal carries every stored key it clears. */
type CheckedEdit =
  | Exclude<NeedsActionEdit, { kind: "include" }>
  | { kind: "include"; keys: string[]; settledAt?: string };

/** The places Action sends letters back to, in the order a report names them. */
const PLACE_ORDER = ["ohmail/News", "ohmail/Receipts", "ohmail/Screened"];

/** The places of the letters sent back, as folders, each once, in the order News, Receipts, Screened out. */
function placesOf(places: readonly (string | null)[]): string[] {
  const here = new Set(places.map((place) => canonicalDestination(place ?? "")));
  return PLACE_ORDER.filter((p) => here.has(p));
}

function checkedEdit(value: unknown): CheckedEdit {
  if (!value || typeof value !== "object" || !("kind" in value)) invalid();
  const v = value as Record<string, unknown>;
  if (v.kind === "enable" && typeof v.enabled === "boolean") return { kind: "enable", enabled: v.enabled };
  if (v.kind === "screened" && typeof v.enabled === "boolean") return { kind: "screened", enabled: v.enabled };
  if (v.kind === "exclude" && typeof v.value === "string") {
    const sender = v.exact === true ? needsActionKeysOf(v.value)[0] : needsActionExclusionOf(v.value);
    if (sender == null) invalid();
    return { kind: "exclude", value: sender };
  }
  if (v.kind === "include" && typeof v.value === "string") {
    const keys = needsActionKeysOf(v.value);
    if (keys.length === 0) invalid();
    return { kind: "include", keys, ...(v.settledAt === undefined ? {} : { settledAt: stampOf(v.settledAt) }) };
  }
  if (v.kind === "resolve" && (v.outcome === "done" || v.outcome === "not_action" || v.outcome === "moved")) {
    return { kind: "resolve", messageId: requireUuid(v.messageId, "messageId"), outcome: v.outcome };
  }
  if (v.kind === "undo_off") {
    const screenedSince = v.screenedSince === null ? null : stampOf(v.screenedSince);
    return { kind: "undo_off", settledAt: stampOf(v.settledAt), since: stampOf(v.since), screenedSince };
  }
  if (v.kind === "reopen") {
    return { kind: "reopen", messageId: requireUuid(v.messageId, "messageId"), settledAt: stampOf(v.settledAt) };
  }
  invalid();
}

type Said = Pick<NeedsActionView, "learned" | "resolved" | "settledAt" | "returned" | "off">;

/** One change inside the erasure fence. Compact clients let sync deliver the rest of a large set. */
async function applyEdit(db: Tx, ctx: ServiceContext, change: CheckedEdit, compact: boolean): Promise<Said> {
  let total: { count: number; places: string[] } | undefined;
  const sample = compact ? { limit: 100, summary(value: NonNullable<typeof total>) { total = value; } } : undefined;
  const returnedOf = (rows: readonly NeedsActionReturned[]) => ({
    ids: rows.map(row => row.messageId),
    places: placesOf(total?.places ?? rows.map(row => row.place)),
    ...(total ? { count: total.count } : {}),
  });
  const reopened = (ids: string[]) => ({ ids, places: [], ...(total ? { count: total.count } : {}) });
  const [account] = await db.select({ aiEnabled: accounts.aiEnabled }).from(accounts).where(eq(accounts.id, ctx.accountId));
  if (change.kind === "enable") {
    if (change.enabled && account?.aiEnabled !== true) throw new ServiceError("conflict", 409, "AI is off for this account");
    if (change.enabled) {
      await setNeedsAction(db, ctx.accountId, true, ctx.now());
      return {};
    }
    // OFF: every lift in Action back to its own place, in one transaction, with one Undo.
    const off = await turnNeedsActionOff(db, ctx.accountId, ctx.now(), sample);
    const returned = returnedOf(off.returned);
    return {
      settledAt: off.settledAt.toISOString(), returned,
      off: {
        settledAt: off.settledAt.toISOString(), since: off.since?.toISOString() ?? null,
        screenedSince: off.screenedSince?.toISOString() ?? null,
        returned: returned.count ?? returned.ids.length, places: returned.places,
      },
    };
  }
  if (change.kind === "undo_off") {
    if (account?.aiEnabled !== true) throw new ServiceError("conflict", 409, "AI is off for this account");
    const settledAt = new Date(change.settledAt);
    const since = new Date(change.since);
    const screenedSince = change.screenedSince === null ? null : new Date(change.screenedSince);
    // The stamps are the ones Off answered: never later than Off itself, so no mail is checked twice.
    if (since > settledAt || (screenedSince !== null && (screenedSince > settledAt || screenedSince < since))) invalid();
    const back = await undoNeedsActionOff(db, ctx.accountId, { settledAt, since, screenedSince }, ctx.now(), sample);
    if (back === null) throw new ServiceError("conflict", 409, "Action was turned on again");
    return { returned: reopened(back) };
  }
  if (change.kind === "screened") {
    if (change.enabled && (await readNeedsActionSince(db, ctx.accountId)) === null) {
      throw new ServiceError("conflict", 409, "Needs action is off for this account");
    }
    await setNeedsActionScreened(db, ctx.accountId, change.enabled, ctx.now());
  } else if (change.kind === "exclude") {
    const r = await excludeNeedsActionSender(db, ctx.accountId, change.value, ctx.now(), sample);
    if (r.held) return {};
    if (!r.added) throw new ServiceError("validation_failed", 400, "The Excluded list is full");
    return { settledAt: r.settledAt.toISOString(), returned: returnedOf(r.returned) };
  } else if (change.kind === "include") {
    // ONE entry: the first key the list holds, as written before as normalised. A learned "www." host is
    // removed by the value Settings shows, and a parent excluded on its own stays.
    const held = new Set((await readNeedsActionExclusions(db, ctx.accountId)).map((e) => e.value));
    const key = change.keys.find((k) => held.has(k));
    if (key !== undefined) {
      const at = change.settledAt === undefined ? null : new Date(change.settledAt);
      const back = await includeNeedsActionSender(db, ctx.accountId, key, at, ctx.now(), sample);
      if (at !== null) return { returned: reopened(back) };
    }
  } else if (change.kind === "resolve") {
    const at = ctx.now();
    const r = await resolveNeedsAction(db, ctx.accountId, change.messageId, change.outcome, at, sample);
    if (r.full) invalid();
    if (r.resolved && change.outcome === "done") {
      await new MessageService().spendResurface(db as unknown as LedgerTx, ctx, [change.messageId], at);
    }
    return {
      learned: r.excluded, resolved: r.resolved,
      ...(r.settledAt ? { settledAt: r.settledAt.toISOString() } : {}),
      ...(r.returned.length > 0 ? { returned: returnedOf(r.returned) } : {}),
    };
  } else {
    const back = await reopenNeedsAction(db, ctx.accountId, change.messageId, new Date(change.settledAt), ctx.now(), sample);
    return { returned: reopened(back === false ? [] : back) };
  }
  return {};
}

/**
 * `GET/PATCH /account/screening` with `needsAction`: Action's switch (Off sends every letter back, with one
 * Undo), "Also check Screened out", the Excluded list (an exclusion sends back what it covers), and the presses
 * on a letter in Action (Done, Not action, Move to its own place) with their Undo. Turning on stamps the
 * watermark, so no letter that arrived before it is ever asked about. Every write is scoped by the caller's
 * account and opened behind the erasure fence. A press answers whether IT settled the letter, the letters it
 * sent back, and the stamp its own Undo names; an Undo reopens that settlement only.
 */
export async function needsActionSettings(
  ctx: ServiceContext, edit?: unknown, options: { idempotency?: IdempotencyClaim | null; compact?: boolean; replay?: boolean; readOnlyFlight?: boolean } = {},
): Promise<NeedsActionView> {
  const change = edit === undefined ? null : checkedEdit(edit);
  const read = async (tx: LedgerTx) => {
    const accountDb = bridgeTx(tx);
    const claim = change && options.idempotency;
    // A simultaneous retry can pass the first lookup before the first press commits.
    if (claim && await readIdempotencyKey(accountDb, ctx.accountId, claim.key, ctx.now())) {
      throw new IdempotencyRaceLost(ctx.accountId, claim.key);
    }
    const said = change === null ? {} : await applyEdit(accountDb, ctx, change, options.compact === true);
    const [account] = await accountDb.select({ aiEnabled: accounts.aiEnabled }).from(accounts).where(eq(accounts.id, ctx.accountId));
    const settings = await readNeedsActionSettings(accountDb, ctx.accountId);
    // Suggestions are optional on a press and its replay. Isolate a failed statement from its transaction.
    const recent = change === null && !options.replay
      ? await recentNeedsActionDomains(accountDb, ctx.accountId)
      : await accountDb.transaction((sp) => recentNeedsActionDomains(bridgeTx(sp), ctx.accountId)).catch(() => []);
    await claimOrLose(tx, ctx, claim, { status: 200, json: said });
    return {
      on: settings.since !== null, screened: settings.screenedSince !== null, aiEnabled: account?.aiEnabled === true,
      excluded: settings.exclusions, recent, ...said,
    };
  };
  // A read-only start already has its account binding and a savepoint. FOR SHARE is
  // unavailable there. Every edit still goes through the account write fence.
  if (change === null && options.readOnlyFlight) return read(ctx.db as unknown as LedgerTx);
  return withAccountTx(ctx, read, { lock: change === null ? "share" : "no key update" });
}
