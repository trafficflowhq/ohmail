import type { PgliteDatabase } from "drizzle-orm/pglite";
import type { mailSchema } from "@trafficflow/db/mail";
import { carryDialect, dialect, type LockMode } from "@trafficflow/db/dialect";
import {
  AccountErasedError, assertBinding, bindDb, bindingOf, BindingRefusedError, carryBinding, claimIdempotencyKey,
  fencedAccountOf, fencedAccountWrite, inTransactionHandle, markFenced, readAccountErasedAt,
  type AccountBound, type LedgerTx, type NothingBound, type Tx,
} from "@trafficflow/db";
import type { SendAdapter } from "@trafficflow/core/mail";
import { asServiceRefusal } from "./erasure-fence.js";
import { IdempotencyRaceLost } from "./errors.js";
import type { SearchTiming } from "./search-timing.js";

/**
 * The database-handle registry — an interface, so a deployment can add its own member. A local
 * install migrates the mail journal alone and hands the builder `mailSchema`; a hosted deployment
 * has more tables and handle kinds. This file names ONLY the local member: the hosted members
 * AUGMENT `DbRegistry` from a private module, so a program built without it sees exactly the
 * truth about itself. A union would name the hosted schema here — erased, but still a private
 * module named in source a public checkout cannot resolve. One type covers every service because
 * nothing uses the relational API: every service goes through `db.select().from(table)`, where
 * the table carries its own type.
 */
export interface DbRegistry {
  /** The mail journal alone — what a local install migrates, and all it can offer. */
  mail: PgliteDatabase<typeof mailSchema>;
}

/** The database handle services run against: whichever members this program's registry declares. */
export type Db = DbRegistry[keyof DbRegistry];

/** A handle bound to one account: what a request with a session and a per-account pass hold. Minted only by the binder. */
export type BoundDb = Db & AccountBound;

/** A handle bound to no account: a route before sign-in, a clock's door. Minted only by the binder. */
export type UnboundDb = Db & NothingBound;

/**
 * What a context and a request's container hold: a handle the binder minted, bound to an account or
 * to nothing. The pool's own handle (`Db`) is neither, and does not fit where this is asked.
 */
export type ContextDb = BoundDb | UnboundDb;

/** An internal pass discovers only IDs before it can bind the row's account. */
export interface PassRosterRow { readonly accountId: string; readonly id: string }
export interface PassRoster {
  (limit: number, offset?: number, priority?: "recovery"): Promise<PassRosterRow[]>;
  /** The walk can still count the entire queue and sweep expired files. */
  readonly wholeStore?: boolean;
}

/**
 * A context's handle for `accountId`, which the caller read from a row and never from a request:
 * bound to that account. No string names "no account": `""` is refused by the binder as any id
 * that is no account's is, and a door that runs for none says so (`bindDb(db, { account: null })`,
 * in a file the binder's list names).
 */
export function dbFor(db: Db, accountId: string): BoundDb {
  return bindDb(db, { account: accountId });
}

/** A credential lookup carries the presented key for one indexed read. */
export function keyedCredentialDb(
  ctx: Pick<ServiceContext, "accountId" | "credentialDb"> & { db: Db }, key: string | null,
): ContextDb {
  if (ctx.credentialDb !== undefined) return bindDb(ctx.credentialDb, { account: null, key });
  return ctx.accountId === ""
    ? bindDb(ctx.db, { account: null, key })
    : bindDb(ctx.db, { account: ctx.accountId, key });
}

/** Registration starts on the unowned credential handle before it creates the account. */
export function registrationContext(ctx: ServiceContext): ServiceContext {
  return { ...ctx, db: ctx.credentialDb ?? ctx.db, accountId: "" };
}

/** Account work after a credential identifies its owner. The request's session stays on the caller's context. */
export function credentialContext(ctx: ServiceContext, accountId: string): ServiceContext {
  if (ctx.accountId === accountId) return ctx;
  return { ...ctx, accountId, db: dbFor(ctx.credentialDb ?? ctx.db, accountId) };
}

/**
 * THE ONE DIALECT BRIDGE (review 020, BACKEND L4). Services are written against the pg builder
 * types while the handle behind `Db` may be PGlite, hosted Postgres or the phone's sqlite-proxy;
 * `carryDialect` keeps the runtime honest and these two carry the type assertion — once, here,
 * instead of 118 hand-spelled `as unknown as` casts. The census
 * (`dialect-bridge-census.test.ts`) pins the raw cast count outside this file at zero, so a new
 * dialect crossing is a call to a named function, never a fresh assertion.
 */
export function bridgeTx(handle: Db | Tx | LedgerTx): Tx {
  return handle as unknown as Tx;
}

/** The other direction: a transaction handle asked the query surface `Db` types. */
export function bridgeDb(handle: Db | Tx | LedgerTx): Db {
  return handle as unknown as Db;
}

/** The caller's `Idempotency-Key` and the hash of the request it was presented with. */
export interface IdempotencyClaim {
  key: string;
  requestHash: string;
}

/**
 * CLAIM THE KEY INSIDE THE MUTATION'S OWN TRANSACTION, or roll the mutation back.
 *
 * One reader for what was six copies. The order is the whole of it: the stored response commits
 * with the effect, so a crash between them is impossible and a retry replays instead of running
 * the mutation twice. A LOST claim means a concurrent same-key request committed first —
 * throwing rolls THIS transaction back in full, and `withIdempotency` answers with the winner's
 * stored response. `response` must be the body the route will return, materialized inside `tx`,
 * or the replay and the first answer disagree.
 */
export async function claimOrLose(
  tx: LedgerTx,
  ctx: { accountId: string; now: () => Date },
  claim: IdempotencyClaim | null | undefined,
  response: { status: number; json: unknown; seq?: number | null },
): Promise<void> {
  if (!claim) return;
  const claimed = await claimIdempotencyKey(tx, {
    accountId: ctx.accountId,
    key: claim.key,
    requestHash: claim.requestHash,
    responseStatus: response.status,
    responseJson: response.json,
    seq: response.seq ?? null,
    now: ctx.now(),
  });
  if (!claimed) throw new IdempotencyRaceLost(ctx.accountId, claim.key);
}

/**
 * Per-request seam handed to every service method. `accountId`/`userId` are
 * derived from the session or bearer token by the handler — NEVER from the
 * request body. `now` is an injectable clock for deterministic tests.
 */
export interface ServiceContext {
  /** Bound to the account this context runs for, or to nothing; never a plain handle (`dbFor`, `serviceContext`). */
  db: ContextDb;
  /** The original request handle, available to public credential ceremonies with an ambient session. */
  credentialDb?: UnboundDb;
  accountId: string;
  userId: string | null;
  now: () => Date;
  requestId: string;
  /** Present on session-scoped requests: the caller's own session id,
   *  used for step-up window checks and "current device" marking. */
  sessionId?: string | null;
  /**
   * Whose credential did this request actually resolve? Called by the auth seams that mint or
   * rotate a session (`establish`, `mintRotation`) with the account the presented credential
   * belongs to, ONLY on their success paths. It exists because the sign-in and token routes
   * answer for an account the request's own session does not name — a browser with no session
   * refreshes a token, and the response belongs to that token's account. The API layer wires this
   * to the response's account header so the header names the body's subject rather than the
   * ambient session (`ACCOUNT_HEADER`, `packages/api/src/app.ts`). Optional and ignored by every
   * other caller.
   */
  noteCredentialAccount?: (accountId: string, familyId?: string) => void;
  /** Client network metadata, threaded for auth audit and lockout. */
  ip?: string;
  userAgent?: string;
  /**
   * The request's raw `Origin` header, threaded for multi-origin WebAuthn.
   * A ceremony is admitted only from an allow-listed origin and is then bound to
   * it; ABSENT (native clients, which send no `Origin`) means "the deployment's
   * default origin". Never trusted for identity — only for origin binding.
   */
  origin?: string;
  /**
   * The access token the request's COOKIE JAR presented beside a sign-in ceremony — set only by the
   * cookie surface's session mint (`webSession`), never from a body. The mint revokes that session
   * and its refresh family in its own transaction, so a late answer for the jar's previous session
   * cannot sign the browser back in. Absent everywhere else.
   */
  supersedes?: string | null;
  /**
   * The resume marker the same jar presented beside that ceremony: the digest of its refresh
   * token, which still names the browser's family once the access cookie has lapsed. Set only by
   * `webSession`; the mint retires that family when it is the signer's own plain browser session.
   */
  supersedesMarker?: string | null;
  /**
   * The same digest from an install's body (`previousSession`): a refresh token of the family the
   * install held before this sign-in. Set by the four desktop sign-in doors and the pairing redeem;
   * the mint ends that family when it is the signer's own and the same kind of install as the new
   * session's (a desktop's, a phone's, a paired browser's).
   */
  supersedesInstall?: string | null;
  /**
   * WHICH RUN OF A LOSSY STORE THIS REQUEST IS BEING ANSWERED FROM — the desktop's local PGlite
   * mints one at every launch that could have lost committed rows (`apps/sidecar/src/db.ts`), and
   * `/sync` stamps it into every cursor and checks it on every read.
   *
   * ABSENT means a store that cannot lose a committed row — the hosted Postgres, the phone's
   * SQLite — which is a different answer from a generation that happens to be its first: only the
   * second admits a cursor issued before the field existed. See `SyncService.decodeCursor`.
   */
  storeGeneration?: number | null;
  /**
   * WHEN THE PRESS THIS REQUEST CARRIES WAS MADE, on this server's clock (`x-ohmail-press-age`):
   * a state verb stamps it as the field's `decided_at` and refuses `409 stale_press` when the field
   * was decided after it. Absent = the request named no age, and the verb decides at `now`.
   */
  pressFloor?: Date | null;
  /** The press is at least `PRESS_AGED_MS` old: only then is its field compared. Absent = fresh. */
  pressAged?: boolean;
  /**
   * A search a newer one from the same window has replaced stops at its next check point
   * (`search-service.ts`). Set by the desktop engine's own door only; absent everywhere else.
   */
  searchSupersede?: SearchSupersede;
  /**
   * The search's client left: `GET /search` hands the request's signal, which the host aborts when the socket closes
   * before the answer is written. On a pooled store the search then leaves the gate's queue, or stops at its next
   * check point and is answered at once (`search-gate.ts`). Absent: nobody can leave.
   */
  searchSignal?: AbortSignal;
  /**
   * Which of the account's askers a search is (`GET /search`: the client's search lane id where it names one): a new
   * question replaces only that asker's older searches (`search-gate.ts`). Absent: the session.
   */
  searchScope?: string;
  /**
   * One turn of the host's event loop, which a long organize walk awaits after a counted amount of
   * work (`@trafficflow/core/mail` `turnsEvery`). Set by the desktop engine's own door only.
   */
  loopTurn?: () => Promise<void>;
  /** Where a search answer spent its time, by phase (`search-timing.ts`). Absent: not recorded. */
  timing?: SearchTiming;
}

/**
 * THE CONTEXT OF ONE ROW OF A PASS. A pass walks rows of many accounts on a handle that names none
 * (`walk`), and whatever it does for one row runs on this: a context whose handle is bound to
 * `accountId`. The handle and the context's account come from the one argument, so they cannot
 * disagree.
 *
 * `accountId` is the account of the row that named the work, read or claimed in this pass: never
 * an id the request carries, never the row before it, never one kept from outside the loop. An
 * empty or malformed id is refused by the binder, and no context is ever bound to nothing here. A
 * walk that carries a key is refused: a keyed door (the session's look-up, the staff door) binds
 * no account. No other place builds a context for an account outside a request.
 */
export function passContext(
  walk: UnboundDb, accountId: string, rest: Omit<ServiceContext, "db" | "accountId">,
): PassContext {
  return { ...rest, db: rosterAccountDb(walk, { accountId }), accountId };
}

/** A pass keeps a plain walk even when it has no work or a separate roster callback. */
export function assertPassWalk(walk: object): void {
  if (bindingOf(walk)?.keyed === true) {
    throw new BindingRefusedError("a pass cannot run on a keyed handle");
  }
}

/** Bind an account discovered by an internal pass, using its plain walk handle. */
export function rosterAccountDb(walk: Db, row: Pick<PassRosterRow, "accountId">): BoundDb {
  const binding = bindingOf(walk);
  if (binding?.account !== null || binding.keyed) {
    throw new BindingRefusedError("a pass needs a plain unbound handle to work for a roster account");
  }
  return dbFor(walk, row.accountId);
}

/** What {@link passContext} answers: a context whose handle is bound to its own account. */
export type PassContext = ServiceContext & { db: BoundDb };

/**
 * A PASS'S DIAL FOR ONE ROW: the adapter of `mailboxId`, opened on `db`, the handle of the row the
 * pass is working on ({@link passContext}). What the opening reads of that mailbox (its credential,
 * its Sent folder, its connection slot) it reads there, under the row's account, and never on the
 * walk. A host with one store and one account may ignore `db`.
 */
export type OpenPassSendAdapter = (mailboxId: string, db: BoundDb) => Promise<SendAdapter>;

/** A search's supersede checks: `check` throws once replaced; `turn` lets the loop read the next request first, then checks. */
export interface SearchSupersede {
  check(): void;
  turn(): Promise<void>;
  /**
   * The server's gate (`search-gate.ts`): a newer request is seen the moment it arrives, so a search checks before its
   * first statement without awaiting, and begin, the settings and the first read stay one write.
   */
  readonly inline?: true;
}

/**
 * REFUSE A TRANSACTION ON A HANDLE THAT DOES NOT NAME ITS CONTEXT'S ACCOUNT, before it opens. A
 * context's handle and its account come by separate ways (a literal, a spread, a service's own
 * context), and here they must agree: the handle names `accountId`, or nothing where the context
 * runs for none (`""`). Refused with the binder's own error, fixed words and never an id: a handle
 * with no binding at all, one that names another account, one that names nothing where an account
 * is asked, one that names an account where none is.
 */
function refuseUnnamed(db: object, accountId: string): void {
  assertBinding(db, accountId === "" ? null : accountId);
}

/**
 * Run `fn` in a transaction, and release its credential report only on COMMIT. The single
 * implementation, on purpose: there were two — one on `SessionLifecycle`, one private to
 * `pairing.ts` — and only the first buffered {@link ServiceContext.noteCredentialAccount}, so a
 * paired-device mint that rolled back still labelled the response with the account it had failed
 * to create. Two copies of a rule is one copy of the rule and one copy of the bug. The buffering:
 * the `txCtx` handed to `fn` reports into a local slot, forwarded only after `transaction()`
 * resolves; a rollback, a throw, or a swallowed commit failure discards it, and the response
 * names nobody. Nesting composes; reporting outside any transaction goes straight through.
 *
 * Before it opens, the context's handle must name the context's account ({@link refuseUnnamed}).
 */
export async function runInTransaction<T>(
  ctx: ServiceContext, fn: (txCtx: ServiceContext) => Promise<T>,
  opts: { readonly fence?: TransactionFence<T> } = {},
): Promise<T> {
  const fence = opts.fence;
  refuseUnnamed(ctx.db, ctx.accountId);
  let pending: string | null = null;
  let pendingFamily: string | undefined;
  const result = await openTransaction(ctx.db, fence, async (db) => {
    return fn({
      ...ctx, db,
      noteCredentialAccount: (accountId, familyId) => {
        pending = accountId;
        pendingFamily = familyId;
      },
    });
  });
  if (pending !== null) ctx.noteCredentialAccount?.(pending, pendingFamily);
  return result;
}

/** A credential identifies its account inside the transaction. No row locks or writes are allowed. */
export function readCredential<T>(db: UnboundDb, fn: (handle: UnboundDb) => Promise<T>): Promise<T> {
  assertBinding(db, null);
  return openTransaction(db, "read only", fn);
}

function openTransaction<T, D extends ContextDb>(
  parent: D, mode: TransactionFence<T> | "read only" | undefined, fn: (db: D) => Promise<T>,
): Promise<T> {
  const fence = mode === "read only" ? undefined : mode;
  // THE FENCE'S ACCOUNT IS NOT HELD TO THE HANDLE'S HERE, and that is owed. A credential's door
  // fences for the account of the row its credential found. Before sign-in its handle names no
  // account; and where a browser signed in as one account presents another's credential, the
  // handle names the first and the fence the second, and the door answers 409 from inside
  // (`refuseCrossAccountCredential`). A refusal here would answer 500 in its place, and end every
  // sign-in and renewal. It becomes one when each such door names its account inside its own
  // transaction and refuses the other's credential before it opens.
  const held = fencedAccountOf(parent);
  if (fence !== undefined && fence.accountId === "") throw new Error("a fenced transaction names no account");
  if (fence !== undefined && held === undefined && inTransactionHandle(parent)) {
    throw new Error("a fenced transaction was opened inside a transaction the fence did not open: "
      + "the account row would not be its first statement");
  }
  if (fence !== undefined && held !== undefined && held !== fence.accountId) {
    throw new Error("a transaction fenced for one account cannot open one fenced for another");
  }
  const tx = bridgeTx(parent);
  return tx.transaction(async (handle) => {
    const db = carryBinding(parent, carryDialect(parent, handle));
    if (held !== undefined) markFenced(db, held);
    else if (fence !== undefined) {
      // THE FIRST STATEMENT. A stamp ends the transaction here, before the body takes a row.
      const erasedAt = await readAccountErasedAt(bridgeTx(db), dialect(parent), fence.accountId);
      if (erasedAt != null) {
        if (fence.onErased !== undefined) return fence.onErased();
        throw asServiceRefusal(new AccountErasedError(fence.accountId));
      }
      markFenced(db, fence.accountId);
    }
    return fn(db);
  }, mode === "read only" ? { accessMode: mode } : undefined);
}

/**
 * The account a transaction writes under, read `FOR SHARE` as its FIRST statement: the erasure
 * takes the same row first, so the only order between them is that row, then the account's own.
 * A stamp answers `onErased()` without running the body, or refuses 410 `account_erased`.
 */
export interface TransactionFence<T> {
  readonly accountId: string;
  readonly onErased?: () => T;
}

/**
 * THE ONE DOOR for a request-scoped write against a table Art. 17 erasure empties: a request valid
 * when it started can otherwise commit after the sweep and recreate erased state. This IS
 * `fencedAccountWrite` — the db package's seam — with the HTTP error shape put on at the edge; it
 * is not a second fence, and there is no other. `mailboxId` fences the MAILBOX too, for a write
 * that belongs to one; `lock` raises the strength for a body that will take `accounts FOR UPDATE`
 * later; `mailboxLock` raises the mailbox row's alone, for a body that writes it; `db` names the
 * handle for a caller that holds one directly. The census reddens a door
 * that is neither fenced, fenced by construction, nor allow-listed. The handle it opens on, `db`
 * included, must name the context's account ({@link refuseUnnamed}).
 */
export async function withAccountTx<T>(
  ctx: ServiceContext, fn: (tx: LedgerTx) => Promise<T>,
  opts: {
    readonly lock?: LockMode;
    readonly db?: ServiceContext["db"];
    readonly mailboxId?: string;
    readonly mailboxLock?: LockMode;
  } = {},
): Promise<T> {
  const db = opts.db ?? ctx.db;
  refuseUnnamed(db, ctx.accountId);
  try {
    return await fencedAccountWrite(
      bridgeTx(db),
      { accountId: ctx.accountId, mailboxId: opts.mailboxId, lock: opts.lock, mailboxLock: opts.mailboxLock },
      async (tx) => fn(tx as unknown as LedgerTx),
    );
  } catch (err) {
    throw asServiceRefusal(err);
  }
}

