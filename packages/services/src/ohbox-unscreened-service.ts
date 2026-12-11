import { and, eq } from "drizzle-orm";
import { mailboxes, ReadDeadlineError, readFlightOf, type LedgerTx, type Tx } from "@trafficflow/db";
import {
  makeDrizzleRepo, OHBOX_UNSCREENED_AUDIT_ACTION, OHBOX_UNSCREENED_GROUPS_MAX,
  OHBOX_UNSCREENED_MESSAGES_MAX, UNSCREENED_CURSOR_MAX_CHARS, UNSCREENED_FIRST_CURSOR, agreeWindowCutoff, isUnscreenedPile, unscreenedCursorOf,
  unscreenedCursorText, unscreenedGroups, unscreenedSourceFolder,
  unscreenedWalk, writeScreenerIntents, type ScreeningAnswer, type UnscreenedCursor, type UnscreenedKnowledge,
  type UnscreenedPile, type UnscreenedScope, type UnscreenedSenderGroup,
} from "@trafficflow/core/adapters/drizzle-repo";
import { ServiceError } from "./errors.js";
import { bridgeTx, withAccountTx, type ServiceContext } from "./context.js";

/* OHBOX MAIL FROM SENDERS NOBODY EVER DECIDED ABOUT — the doors a person presses. The set is
   named once in core (`unscreened-set.ts`): the Screener's offer counts and moves it here, and the
   organize decision counts the one mailbox and window here before the press, which the organizer
   then moves after it. Asked of News or Receipts inside the account's screening window,
   it is that pile's note.
   The number shown and the number moved come from the same walk.

   ONE REQUEST DOES BOUNDED WORK, AND THE READS NEVER TAKE THE POOL. Every door here hands the walk
   the same time budget; a read it stopped says where (`next`) and the client's next call goes on
   from there. And at most {@link READS_AT_ONCE} reads walk at a time in one process, whoever asks:
   a walk holds a pooled connection for each of its statements, and four of them held all four. */

export {
  OHBOX_UNSCREENED_AUDIT_ACTION, OHBOX_UNSCREENED_GROUPS_MAX, OHBOX_UNSCREENED_MESSAGES_MAX,
  UNSCREENED_CURSOR_MAX_CHARS, isUnscreenedPile,
};
export type { UnscreenedPile, UnscreenedSenderGroup };

/**
 * How long one read of the offer or of a pile's note may walk, including its database waits.
 * What it did not reach, the next call reads.
 */
export const UNSCREENED_WALK_BUDGET_MS = 4_000;

/**
 * The longer budget for the first-run count and the press. Inside the
 * limit too, and long enough that a slow store (a phone's) still counts and moves the whole set.
 */
export const UNSCREENED_ONE_CALL_BUDGET_MS = 20_000;

/** Reads of this set one process walks at a time: half the hosted instance's pooled connections. */
export const READS_AT_ONCE = 2;

const turns: { free: number; waiting: Array<() => void> } = { free: READS_AT_ONCE, waiting: [] };

/**
 * A TURN TO WALK, or false when `ms` ran out first. The wait holds no connection and no statement,
 * so a read that gives up leaves nothing behind. {@link endTurn} hands the turn on.
 */
function takeTurn(ms: number): Promise<boolean> {
  if (turns.free > 0) {
    turns.free--;
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    const mine = (): void => { clearTimeout(timer); resolve(true); };
    const timer = setTimeout(() => {
      turns.waiting.splice(turns.waiting.indexOf(mine), 1);
      resolve(false);
    }, ms);
    turns.waiting.push(mine);
  });
}

function endTurn(): void {
  const next = turns.waiting.shift();
  if (next) next(); else turns.free++;
}

/** What a read brings beside its scope: where to go on, and the budget's own dials. */
export interface UnscreenedRead {
  /** The `next` an earlier answer carried: this read goes on from there. */
  after?: string;
  /** {@link UNSCREENED_WALK_BUDGET_MS} unless a caller says otherwise. */
  budgetMs?: number;
  /** The clock the budget is read on. */
  clock?: () => number;
}

/** A budget as the walk takes it, less what the wait for a turn used. */
function walkBudget(ms: number, waitedFrom: number, clock?: () => number): { budgetMs: number; clock?: () => number } {
  const left = ms - ((clock ?? Date.now)() - waitedFrom);
  return { budgetMs: Math.max(0, left), ...(clock ? { clock } : {}) };
}

/** The screen: the groups and how many messages they hold. */
export interface UnscreenedSummary {
  groups: UnscreenedSenderGroup[];
  total: number;
  /** False when the walk or the group list stopped at its bound: `total` is then a floor. */
  complete: boolean;
  /**
   * Where the next call goes on ({@link UnscreenedRead.after}): present only when this one's budget
   * or page bound stopped it with senders unread. A full offer carries none.
   */
  next?: string;
}

/** What a press did. A second press over the same set is empty — the moved rows leave the set. */
export interface UnscreenedResult {
  screened: UnscreenedSenderGroup[];
  total: number;
  /** Where the press can resume when the walk stopped early. */
  next?: string;
}

const FULL_PRESS = { letters: OHBOX_UNSCREENED_MESSAGES_MAX, groups: OHBOX_UNSCREENED_GROUPS_MAX };

/** A write cursor carries the remaining allowance once any letters have moved. */
function pressPageOf(after: unknown): { from: UnscreenedCursor | null; letters: number; groups: number } {
  if (after === undefined) return { from: null, ...FULL_PRESS };
  if (typeof after === "string" && after.length <= 2 * UNSCREENED_CURSOR_MAX_CHARS) {
    const plain = unscreenedCursorOf(after);
    if (plain !== null) return { from: plain, ...FULL_PRESS };
    let value: unknown;
    try { value = JSON.parse(after); } catch { /* Refused below. */ }
    if (Array.isArray(value) && value.length === 3) {
      const [cursor, letters, groups] = value as unknown[];
      const from = typeof cursor === "string" ? unscreenedCursorOf(cursor) : null;
      if (from !== null &&
          typeof letters === "number" && Number.isInteger(letters) && letters > 0 && letters <= FULL_PRESS.letters &&
          typeof groups === "number" && Number.isInteger(groups) && groups > 0 && groups <= FULL_PRESS.groups) {
        return { from, letters, groups };
      }
    }
  }
  throw new ServiceError("validation_failed", 400, "after must be the next of an earlier answer");
}

/** The repo the walk reads the gate's knowledge through, bound to the caller's transaction. */
const knowledgeOf = (t: Tx): UnscreenedKnowledge =>
  makeDrizzleRepo(t as unknown as Parameters<typeof makeDrizzleRepo>[0]);

/** The offer or pile scope inside the account's window; `from` is where the walk goes on. */
async function scopeFor(
  db: Tx, accountId: string, now: Date, pile: UnscreenedPile | undefined, from: UnscreenedCursor | null = null,
): Promise<UnscreenedScope> {
  const cutoff = await agreeWindowCutoff(db, accountId, now);
  return pile === undefined ? { kind: "offer", cutoff, from } : { kind: "pile", pile, cutoff, from };
}

/**
 * The whole offer in one read, inside the account's window — or, given a pile, the letters in News
 * or Receipts from senders nobody let in inside the same window. `total` is the SHOWN groups' messages and
 * nothing else — every message has one sender, so a list cut at the bound must not report mail
 * behind the cut.
 */
export async function unscreenedSummary(
  db: Tx, accountId: string, now: Date, pile?: UnscreenedPile, turn?: () => Promise<void>, read: UnscreenedRead = {},
): Promise<UnscreenedSummary> {
  const from = read.after === undefined ? null : unscreenedCursorOf(read.after);
  if (read.after !== undefined && from === null) {
    throw new ServiceError("validation_failed", 400, "after must be the next of an earlier answer");
  }
  const budget = read.budgetMs ?? UNSCREENED_WALK_BUDGET_MS;
  const deadline = Date.now() + budget;
  const asked = (read.clock ?? Date.now)();
  // No turn inside the budget: nothing was read, and the same place is where the next call goes on.
  const unread = (): UnscreenedSummary => ({
    groups: [], total: 0, complete: false, next: unscreenedCursorText(from ?? UNSCREENED_FIRST_CURSOR),
  });
  if (!await takeTurn(budget)) return unread();
  try {
    const reader = readFlightOf(db, { deadline }) ?? db;
    const walk = await unscreenedWalk(reader, knowledgeOf(reader), accountId, {
      lock: false, stopAt: OHBOX_UNSCREENED_MESSAGES_MAX, scope: await scopeFor(reader, accountId, now, pile, from),
      ...(turn ? { turn } : {}), ...walkBudget(budget, asked, read.clock),
    });
    const groups = unscreenedGroups(walk.rows);
    // Either bound makes `total` a floor: the walk's message bound or the shown groups' sender bound.
    const shown = walk.senders <= OHBOX_UNSCREENED_GROUPS_MAX;
    return {
      groups, total: groups.reduce((n, g) => n + g.count, 0), complete: walk.complete && shown,
      // A part that had to leave groups out is a full offer: going on would pass them by unshown.
      ...(walk.next === null || !shown ? {} : { next: unscreenedCursorText(walk.next) }),
    };
  } catch (err) {
    if (err instanceof ReadDeadlineError) return unread();
    throw err;
  } finally {
    endTurn();
  }
}

/**
 * THE OFFER'S PRESS. Moves the named sender groups — or every group shown — to the Screener as
 * intents; the organizer's reconciler performs the move. Idempotent by the predicate. Given a
 * pile, it screens that pile's letters from senders nobody let in.
 */
export async function screenUnscreened(
  ctx: ServiceContext, opts: { addresses?: readonly string[]; pile?: unknown; after?: unknown } = {},
): Promise<UnscreenedResult> {
  if (opts.pile !== undefined && !isUnscreenedPile(opts.pile)) {
    throw new ServiceError("validation_failed", 400, "pile must be news or receipts");
  }
  const pile = opts.pile;
  const wanted = opts.addresses;
  if (wanted !== undefined) {
    if (!Array.isArray(wanted)) {
      throw new ServiceError("validation_failed", 400, "addresses must be an array");
    }
    if (wanted.length > OHBOX_UNSCREENED_GROUPS_MAX) {
      throw new ServiceError("validation_failed", 400, "too many sender groups in one press");
    }
    if (wanted.some((a) => typeof a !== "string" || a === "" || a.length > 320)) {
      throw new ServiceError("validation_failed", 400, "addresses must be sender addresses");
    }
  }
  const { from, letters, groups } = pressPageOf(opts.after);
  const named = wanted === undefined ? undefined : [...new Set(wanted.map((a) => a.toLowerCase()))];

  // Through the fence: a request valid when it started must not commit rows after an erasure.
  return withAccountTx(ctx, async (t) => {
    const tx = bridgeTx(t);
    const now = ctx.now();
    const scope = await scopeFor(tx, ctx.accountId, now, pile, from);
    // A person's press is not queued behind the reads; out of time it moves what it reached.
    const walk = await unscreenedWalk(tx, knowledgeOf(tx), ctx.accountId, {
      lock: true, stopAt: letters, scope, budgetMs: UNSCREENED_ONE_CALL_BUDGET_MS,
      ...(named === undefined ? {} : { senders: named }),
      ...(ctx.loopTurn ? { turn: ctx.loopTurn } : {}),
    });
    const result = walk.rows.length === 0 ? { screened: [], total: 0 } : await writeScreenerIntents(tx, t as unknown as LedgerTx, {
      accountId: ctx.accountId, rows: walk.rows, now, via: pile === undefined ? "offer" : "pile",
      groups: "shown", maxGroups: groups,
      from: unscreenedSourceFolder(scope),
      ...(ctx.loopTurn ? { turn: ctx.loopTurn } : {}),
    });
    const lettersLeft = letters - result.total;
    const groupsLeft = groups - result.screened.length;
    if (walk.next === null || lettersLeft === 0 || groupsLeft === 0) return result;
    const cursor = unscreenedCursorText(walk.next);
    const next = lettersLeft === FULL_PRESS.letters && groupsLeft === FULL_PRESS.groups
      ? cursor
      : JSON.stringify([cursor, lettersLeft, groupsLeft]);
    return { ...result, next };
  });
}

/** What agreeing will move, read before the press: the same walk the organizer's slices run after it. */
export interface OrganizeDecisionCount {
  /** Letters the agree moves: the whole set, a floor when `complete` is false. */
  letters: number;
  /** Distinct senders among them. */
  senders: number;
  /** The same as `letters`, kept on the wire for older clients. */
  total: number;
  /** False when the walk's page bound stopped it, so `total` is a floor. */
  complete: boolean;
  /** One slice's move bound, read rather than carried as a client constant. */
  max: number;
  /** False while the mailbox's first import is still reading it: the count is what the store holds so far. */
  mirrored: boolean;
}

/**
 * THE COUNT THE ORGANIZE DECISION NAMES — this mailbox, the window the answer would store, the
 * person's own filing left out. A read: no lock, no write, no mailbox opened. A mailbox that is
 * not the caller's, or is removed, is a 404 — the same answer `GET /mailboxes/:id` gives.
 */
export async function organizeDecisionCount(
  ctx: ServiceContext, mailboxId: string, answer: ScreeningAnswer,
): Promise<OrganizeDecisionCount> {
  const days = answer.dormancyDays;
  if (days !== undefined && (!Number.isInteger(days) || days < 1 || days > 365)) {
    throw new ServiceError("validation_failed", 400, "dormancyDays must be an integer between 1 and 365");
  }
  if (answer.scope !== undefined && answer.scope !== "window" && answer.scope !== "all_time") {
    throw new ServiceError("validation_failed", 400, "screeningScope must be window or all_time");
  }
  const db = bridgeTx(ctx.db);
  const [mb] = await db.select({ status: mailboxes.status, importedAt: mailboxes.initialImportCompletedAt }).from(mailboxes)
    .where(and(eq(mailboxes.id, mailboxId), eq(mailboxes.accountId, ctx.accountId))).limit(1);
  if (!mb || mb.status === "disabled") throw new ServiceError("not_found", 404, "mailbox not found");
  const cutoff = await agreeWindowCutoff(db, ctx.accountId, ctx.now(), answer);
  const asked = Date.now();
  const counted = (letters: number, senders: number, complete: boolean): OrganizeDecisionCount => ({
    letters, senders, total: letters, complete, max: OHBOX_UNSCREENED_MESSAGES_MAX, mirrored: mb.importedAt !== null,
  });
  // No turn inside the budget: nothing counted yet, which is a floor of none.
  if (!await takeTurn(UNSCREENED_ONE_CALL_BUDGET_MS)) return counted(0, 0, false);
  try {
    const walk = await unscreenedWalk(db, knowledgeOf(db), ctx.accountId, {
      lock: false, scope: { kind: "agree", mailboxId, cutoff }, ...(ctx.loopTurn ? { turn: ctx.loopTurn } : {}),
      ...walkBudget(UNSCREENED_ONE_CALL_BUDGET_MS, asked),
    });
    return counted(walk.matched, walk.senders, walk.complete);
  } finally {
    endTurn();
  }
}
