import { randomUUID } from "node:crypto";
import { carryDialect } from "@trafficflow/db/dialect";
import { dialect } from "@trafficflow/db/dialect";
import { and, asc, count, desc, eq, gt, gte, inArray, isNotNull, isNull, lt, max, ne, or, type SQL } from "drizzle-orm";
import { devices, pairingTokens, refreshTokens, sessions, users, type Tx } from "@trafficflow/db";
import { bridgeTx, credentialContext, keyedCredentialDb, runInTransaction, type ContextDb, type Db, type ServiceContext, type TransactionFence, type UnboundDb } from "../context.js";
import { createLogger } from "@trafficflow/core/mail";
import { ServiceError } from "../errors.js";
import { CALENDAR_TOKEN_PREFIX, generateToken, hashToken } from "./crypto.js";
import { ringDeviceRevoked } from "./device-doorbell.js";
import { surfaceTtls, type SurfaceTtls } from "./config.js";
import type { SessionSurface } from "./config-types.js";
import type { AuthConfig } from "./types.js";
import type {
  SessionEstablished, OAuthTokens, Device, DeviceKind, SessionUser, TwofaEnrolled, AuthAuditEvent,
} from "./types.js";

/**
 * A live session for one account may not present a credential for another. The sign-in and token
 * routes are `public`: the route resolves a SECOND credential out of the body, and nothing
 * compared it to the session's — a caller holding a session for A could post B's refresh token
 * and get B's tokens minted on a request the stack labelled as A's. Not an escalation (it needs
 * B's credential) but a CONFUSION the response's account header cannot describe honestly, so it
 * is refused: a 409 about the REQUEST, not a 401 — both credentials are valid, and that is the
 * problem. A sessionless caller is unaffected: `ctx.accountId` is `""` when no session resolved.
 */
export function refuseCrossAccountCredential(ctx: Pick<ServiceContext, "accountId">, credentialAccountId: string): void {
  if (ctx.accountId && ctx.accountId !== credentialAccountId) {
    throw new ServiceError(
      "session_conflict", 409,
      "this browser holds a session for a different account — sign out before using this credential",
    );
  }
}

/**
 * A MINT'S LAST STATEMENT: the session that asked for the grant, still live, read FOR SHARE — or 401.
 * The route checked it when the request came in; a revoke can commit after that. Every mint takes
 * {@link lockUserRow} first, so a mint that waited for a revoke finds its session revoked here and
 * rolls back, and a revoke that waited for a mint voids what it committed. Last, after the door's
 * own writes, so a session revoked by any other door while they ran is seen too. SHARE and not KEY
 * SHARE: the claim writes `revoked_at`, a non-key column, which KEY SHARE would not hold off.
 */
export async function holdLiveSession(tx: Tx, ctx: ServiceContext): Promise<{ lastTwofaAt: Date | null }> {
  if (!ctx.sessionId) throw new ServiceError("unauthorized", 401, "no active session");
  const [live] = await dialect(ctx.db).forUpdate(tx.select({ lastTwofaAt: sessions.lastTwofaAt }).from(sessions)
    .where(and(eq(sessions.id, ctx.sessionId), isNull(sessions.revokedAt))).limit(1), { mode: "share" });
  if (!live) throw new ServiceError("unauthorized", 401, "no active session");
  return live;
}

/**
 * THE USER ROW, FOR NO KEY UPDATE: every grant mint takes it as its first statement after the fence,
 * and every revoke before its first void. A mint and a revoke of one user then wait for each other
 * whole, so a sign-out everywhere, a password change or an authenticator removal also ends a sign-in
 * whose grant is minted while it runs, and a desktop link's supersede cannot deadlock against a
 * revoke's second void. A writer that only references the user (a foreign key reads the row FOR KEY
 * SHARE) is not held off.
 */
export async function lockUserRow(tx: Tx, userId: string): Promise<void> {
  await dialect(tx).forUpdate(tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).limit(1),
    { mode: "no key update" });
}

/**
 * WHAT KIND OF FAILURE WAS THAT — one classification, read by this module's recovery arm and by
 * the route that answers a browser. `session_refused`: the server judged THIS session (an unknown,
 * expired or replayed token, a revoked or capped session), so the jar holds nothing worth keeping.
 * `request_refused`: a 4xx about the REQUEST (a credential for another account) — this browser's
 * own session was never judged. `fault`: a 5xx `ServiceError`, or anything that is not one at all;
 * NOTHING was decided, and a token the server still honours must survive for the next attempt.
 * Both defects it replaces mapped a fault onto a verdict — a jar destroyed, and a reuse sweep.
 */
export type RefreshFailure = "session_refused" | "request_refused" | "fault";

/*
 * THE REFRESH DOOR NAMES ITS REFUSAL IN THREE CODES, all 401: `refresh_missing` (no token was
 * presented), `refresh_expired` (the idle window closed, or a recovery killed the row; also a
 * session revoked only after its window closed), and
 * `refresh_revoked` for everything else — unknown, revoked, reused, a dead session, a capped
 * one. Unknown and revoked share a code on purpose: a probe must not learn whether a token was
 * ever minted. The messages stay as they were; the phone keys on the reuse sentence.
 */

/**
 * WHY A REUSE SWEEP'S OWN REFUSAL SAID SO: `details.cause` on that one 401, so the copy that
 * presented a renewed token can be told. Every later presentation answers without it (no oracle).
 */
export const REFRESH_REUSE_CAUSE = "reuse";

export function classifyRefreshFailure(err: unknown): RefreshFailure {
  if (!(err instanceof ServiceError) || err.httpStatus >= 500) return "fault";
  return err.httpStatus === 401 ? "session_refused" : "request_refused";
}

const isAccountErased = (err: unknown): boolean => err instanceof ServiceError && err.code === "account_erased";

/**
 * THE REFRESH DOOR'S ANSWER FOR AN ACCOUNT ERASED UNDER IT: the 401 a token gets once the erasure has
 * deleted it, so the cookie door clears the jar and a declared client is told `account_erased`.
 * Never the reuse sentence, which the phone shows as theft.
 */
const erasedRefusal = (): ServiceError => new ServiceError("refresh_revoked", 401, "invalid refresh token");

/** A `.catch` for the fenced rotation arms: an erased account becomes {@link erasedRefusal}. */
const erasedAsRevoked = (err: unknown): never => { throw isAccountErased(err) ? erasedRefusal() : err; };

/**
 * SessionLifecycle — the session MACHINERY, carved out of `AuthService` so the desktop-as-host
 * tier can run it: `establish`, rotation with reuse detection, family revocation, logout,
 * devices, step-up introspection, the paired-device mint. NOT the identity ceremony — that stays
 * on `AuthService`, which extends this and overrides the hosted hooks (`audit`, `throttleReset`,
 * `twofaEnrolled`, `pruneWakeRegistrations`, …) naming cloud-half tables. The desktop engine bundles this
 * module, so everything reached is the SHARED half (mail 0060); `auth-entry-census.test.ts` pins
 * the closure. One rotation protocol on both tiers: two implementations of reuse detection is how
 * one tier's stolen token stays alive on the other.
 */

const asTx = (ctx: ServiceContext): Tx => bridgeTx(ctx.db);
const authLog = createLogger({ service: "auth" });

/** What the rotation's transaction decided — the only three things that leave it. */
type HotPathVerdict =
  | { kind: "minted"; tokens: OAuthTokens }
  | { kind: "refused"; message: string }
  | { kind: "unclaimed" };

/** The widest client-chosen attempt id this server will record. */
const ATTEMPT_ID_MAX_CHARS = 128;

/**
 * The attempt id's door — bounded, because it is a client-chosen string that lands in a column,
 * and REFUSED rather than quietly dropped: a client whose id this server will not record needs to
 * hear that now, while its token is still live, not at the retry where a dropped id would look
 * like theft. Read before `rotateRefresh` for the same reason the cross-account refusal is:
 * a refused request rotates nothing. Absent stays `undefined` — every client written before this
 * field sends none and gets the strict arm it has always had.
 */
export function readAttemptId(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string" || raw.trim() === "") {
    throw new ServiceError("validation_failed", 400, "attemptId must be a non-empty string");
  }
  if (raw.length > ATTEMPT_ID_MAX_CHARS) {
    throw new ServiceError("validation_failed", 400,
      `attemptId is ${raw.length} characters; the limit is ${ATTEMPT_ID_MAX_CHARS}`);
  }
  return raw;
}

/**
 * The closed set a paired device may declare itself as — `devices.kind`'s own vocabulary,
 * now the shared {@link DeviceKind} (see its doc for the legacy `"macos"` reading and why
 * new kinds are server-side enablement until clients declare them).
 */
export type PairedDeviceKind = DeviceKind;
export const PAIRED_DEVICE_KINDS: ReadonlySet<string> = new Set<PairedDeviceKind>([
  "web", "macos", "desktop-linux", "desktop-macos", "desktop-windows",
  "mobile-android", "mobile-ios",
]);

/**
 * The kinds {@link SessionLifecycle.establish} auto-mints a device row for, with the label the
 * row gets — the desktop family and nothing else. `web` is absent because a browser ceremony
 * mints no row (see the comment at the mint), and the mobile kinds are absent because a phone
 * only ever arrives through the pairing redeem, which pre-creates its row with the mint-time
 * label and passes `deviceId` in. The map is therefore the whole answer to "which kinds are
 * named devices by construction", and adding a kind here is a decision, not a default.
 */
const AUTO_MINT_DEVICE_LABELS: Partial<Record<DeviceKind, string>> = {
  "macos": "ohmail for Mac",
  "desktop-linux": "ohmail for Linux",
  "desktop-macos": "ohmail for Mac",
  "desktop-windows": "ohmail for Windows",
};

/**
 * WHICH KIND OF INSTALL A NAMED SESSION IS, for `previousSession`: a sign-in ends the previous
 * family only when it is the same kind of install's, so a phone's re-pair never ends the desktop
 * and a desktop's sign-in never ends a phone. `named` is a device row: a browser sign-in mints
 * none, and only a paired browser (the pairing redeem's row) has a family it can name.
 */
export type InstallClass = "desktop" | "phone" | "paired-web";

/**
 * Does a sign-in of `kind` that brings no device row of its own make one? The label map's own
 * answer, for a caller that has to know after its sign-in committed whether a named device was made
 * (`device-doorbell.ts`). A pairing and the desktop approval bring their row and are not asked.
 */
export function mintsNamedDevice(kind: DeviceKind): boolean {
  return Object.hasOwn(AUTO_MINT_DEVICE_LABELS, kind);
}

export function installClassOf(kind: string, named: boolean): InstallClass | null {
  if (Object.hasOwn(AUTO_MINT_DEVICE_LABELS, kind)) return "desktop";
  if (kind === "mobile-android" || kind === "mobile-ios") return "phone";
  return kind === "web" && named ? "paired-web" : null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The age cutoff `revokeWebSessions` accepts, in whole days. `1` is the smallest window that
 * still means "not today's sessions" — the thing the cutoff exists for; `3650` is ten years,
 * past which the value stops narrowing anything a `last_seen_at` can hold.
 */
export const REVOKE_WEB_SESSIONS_MIN_AGE_DAYS = 1;
export const REVOKE_WEB_SESSIONS_MAX_AGE_DAYS = 3650;

/**
 * Refused HERE and not only at the route, so a second caller cannot be added past the bound —
 * the reason `organizeHere` checks its own `dormancyDays` inside the transaction. Only an
 * OMITTED value means "no cutoff": `null` is a client bug, and silently reading it as "revoke
 * every other session" is the exact failure this parameter was added to remove.
 */
export function assertWebSessionAge(days: number | undefined): void {
  if (days === undefined) return;
  if (typeof days !== "number" || !Number.isInteger(days)
    || days < REVOKE_WEB_SESSIONS_MIN_AGE_DAYS || days > REVOKE_WEB_SESSIONS_MAX_AGE_DAYS) {
    throw new ServiceError(
      "validation_failed", 400,
      `olderThanDays must be a whole number between ${REVOKE_WEB_SESSIONS_MIN_AGE_DAYS} and ${REVOKE_WEB_SESSIONS_MAX_AGE_DAYS}`,
    );
  }
}

/** What a completed sign-in made. */
export interface SignInMade {
  readonly sessionId: string;
  /** It has a device row: a paired phone, a desktop app. A plain browser has none. */
  readonly named: boolean;
  /** No news: the account's first, a handoff on the same phone, or a device signing in again. */
  readonly expected: boolean;
}

export interface SessionLifecycleDeps {
  config: AuthConfig;
}

export class SessionLifecycle {
  constructor(private readonly lifecycleDeps: SessionLifecycleDeps) {}

  protected get cfg(): AuthConfig {
    return this.lifecycleDeps.config;
  }

  /**
   * Run `fn` inside ONE database transaction, handing it a {@link ServiceContext}
   * bound to that transaction so ctx-taking helpers (`establish`,
   * `exchangeEnrollmentSession`, `audit`) join it instead of autocommitting
   * alongside it. The cast mirrors {@link asTx}: `Tx` and `Db` are the same runtime
   * object with different static shapes.
   */
  /**
   * Where `noteCredentialAccount` becomes commit-side. The reporting seam labels the response
   * with the account a credential resolved to, and its callers run inside transactions here:
   * reporting straight through mutated request state before the transaction justifying it
   * committed — a rolled-back mint left the response labelled as though the rolled-back session
   * existed. So a `txCtx` reports into a BUFFER, forwarded only after `transaction()` resolves: a
   * rollback, a throw or a swallowed commit failure discards it. Nesting composes — an inner
   * transaction forwards into the outer's buffer on its own commit. Reporting outside any
   * transaction goes straight through.
   */
  protected async inTransaction<T>(
    ctx: ServiceContext, fn: (txCtx: ServiceContext) => Promise<T>,
    opts: { readonly fence?: TransactionFence<T> } = {},
  ): Promise<T> {
    // Delegates, and does not re-implement: `runInTransaction` is the ONE buffered wrapper, and
    // the reason it is shared is that the second copy of this rule — private to `pairing.ts` —
    // never learned to buffer at all. The fence rides along: one opener, one rule.
    return runInTransaction(ctx, fn, opts);
  }

  /**
   * Sign out, and name the families this call revoked (the hosted override prunes by them). Three
   * arms: every session of the user (`allDevices`, which also voids the user's pending grants —
   * {@link voidPendingGrants}), the family a presented REFRESH TOKEN names (`refreshToken`, the
   * web's door — {@link logoutByRefresh}), or the session this request resolved. The user refusal
   * lives in the two arms that need a user: the refresh arm serves a browser whose access token a
   * rotation it never heard about has already replaced.
   */
  async logout(
    ctx: ServiceContext, b: {
      allDevices?: boolean; refreshToken?: string; expectedFamily?: string; browser?: boolean; expectedAccount?: string;
    } = {},
  ): Promise<{ familyIds: string[] }> {
    const db = asTx(ctx);
    const now = ctx.now();
    if (!b.allDevices && b.refreshToken !== undefined) return this.logoutByRefresh(ctx, b.refreshToken, now, b);
    const userId = this.requireUser(ctx);
    let familyIds: string[] = [];
    if (b.allDevices) {
      // MASS LOGOUT IS DEVICE REVOCATION IN EFFECT, so it takes device revocation's gate.
      // Without this, any full session could sign out EVERY session and refresh family of the
      // user — and on the desktop-host door that meant a paired bearer, whose NULL factor stamp
      // exists precisely so it cannot revoke devices, could kill the launch session and every
      // other paired device in one request. The caller's OWN sign-out (the arm below) stays
      // ungated: taking back your own credential must never be hard, and it can only reduce
      // risk. `allDevices` reduces EVERYBODY's — which is the same act `revokeDevice` gates.
      await this.requireStepUp(ctx);
      if (ctx.sessionId) await this.ownSignOut(db, eq(sessions.id, ctx.sessionId), now);
      // In id order first, erasure's step-7 order, as `revokeClaimedSessions` takes them; the user
      // row first and the pending grants voided before the claim and again after it, as there.
      familyIds = await this.inTransaction(ctx, async (txCtx) => {
        const tx = asTx(txCtx);
        await lockUserRow(tx, userId);
        await this.voidPendingGrants(tx, userId, now);
        const mine = and(eq(sessions.userId, userId), isNull(sessions.revokedAt));
        await dialect(ctx.db).forUpdate(tx.select({ id: sessions.id }).from(sessions).where(mine).orderBy(asc(sessions.id)));
        const revoked = await tx.update(sessions).set({ revokedAt: now }).where(mine)
          .returning({ familyId: sessions.familyId, deviceId: sessions.deviceId });
        if (revoked.some((s) => s.deviceId === null)) await this.browsersSignedOut(tx, userId, txCtx);
        await tx.update(refreshTokens).set({ revokedAt: now })
          .where(and(eq(refreshTokens.userId, userId), isNull(refreshTokens.revokedAt)));
        await this.voidPendingGrants(tx, userId, now);
        return [...new Set(revoked.map((r) => r.familyId))];
      });
    } else if (ctx.sessionId) {
      const s = (await db.select().from(sessions).where(eq(sessions.id, ctx.sessionId)).limit(1))[0];
      if ((b.expectedFamily !== undefined && s?.familyId !== b.expectedFamily)
        || (b.expectedAccount !== undefined && s?.accountId !== b.expectedAccount)) {
        throw new ServiceError("session_mismatch", 409, "the browser session changed");
      }
      if (s) {
        await this.ownSignOut(db, eq(sessions.familyId, s.familyId), now);
        await this.revokeFamily(db, s.familyId, now);
        familyIds = [s.familyId];
      }
    }
    const u = (await db.select().from(users).where(eq(users.id, userId)).limit(1))[0];
    if (u) await this.audit(db, u, "logout", undefined, ctx);
    return { familyIds };
  }

  /**
   * THE WEB'S SIGN-OUT: the family the presented refresh token names, in ANY state — live,
   * consumed, expired or revoked, because a sign-out mints nothing — plus the family of the
   * session this request resolved. A tab whose renewal answer was lost holds a replaced access
   * token and the spent refresh token of a live family; only the second still names it. No
   * cross-account refusal: that exists for MINTING, and a 409 here would leave the other family
   * live in this jar. Revoke and audit are one transaction, and a bookkeeping fault never vetoes
   * the revoke (the reuse sweep's rule). Nothing named at all is a 401 the door clears the jar on.
   */
  private async logoutByRefresh(
    ctx: ServiceContext, presented: string, now: Date,
    expected: { expectedFamily?: string; browser?: boolean; expectedAccount?: string },
  ): Promise<{ familyIds: string[] }> {
    const db = asTx(ctx);
    const digest = hashToken(presented);
    const [row] = await bridgeTx(keyedCredentialDb(ctx, digest)).select({
      familyId: refreshTokens.familyId, userId: refreshTokens.userId, sessionId: refreshTokens.sessionId,
      accountId: refreshTokens.accountId,
    }).from(refreshTokens).where(eq(refreshTokens.tokenHash, digest)).limit(1);
    const sessionId = ctx.sessionId ?? null;
    const [own] = sessionId
      ? await db.select({ familyId: sessions.familyId, userId: sessions.userId, accountId: sessions.accountId })
        .from(sessions).where(eq(sessions.id, sessionId)).limit(1)
      : [];
    const family = expected.expectedFamily ?? (expected.browser ? row?.familyId : undefined);
    if ((expected.browser && !row && own)
      || (family !== undefined && (row?.familyId !== family || (own && own.familyId !== family)))
      || (expected.expectedAccount !== undefined && row?.accountId !== expected.expectedAccount)) {
      throw new ServiceError("session_mismatch", 409, "the browser session changed");
    }
    // family → whose sign-out it is, for the audit row: the token's session, else the resolved one.
    const named = new Map<string, { userId: string; sessionId: string; accountId: string }>();
    if (row) named.set(row.familyId, { userId: row.userId, sessionId: row.sessionId, accountId: row.accountId });
    if (own && sessionId && !named.has(own.familyId)) {
      named.set(own.familyId, { userId: own.userId, sessionId, accountId: own.accountId });
    }
    if (named.size === 0) throw new ServiceError("unauthorized", 401, "nothing to sign out");
    // A jar can name two families. Each uses its own account fence and commits independently.
    for (const [familyId, who] of named) {
      const owner = credentialContext(ctx, who.accountId);
      try {
        await this.inTransaction(owner, async (txCtx) => {
          const tx = asTx(txCtx);
          await this.noteOwnSignOut(tx, eq(sessions.familyId, familyId), now);
          await this.revokeFamily(tx, familyId, now);
          const [user] = await tx.select().from(users).where(eq(users.id, who.userId)).limit(1);
          await this.audit(tx, user ?? null, "logout", undefined, txCtx,
            `family=${familyId} session=${who.sessionId} by=refresh`);
        }, { fence: { accountId: who.accountId, onErased: () => undefined } });
      } catch {
        // A bookkeeping failure must leave the family revoked.
        await this.revokeFamily(asTx(owner), familyId, now);
      }
      try {
        await this.pruneWakeRegistrations(asTx(owner), [familyId]);
      } catch (err) {
        authLog.error("auth_logout_wake_prune_failed", {
          requestId: ctx.requestId, count: 1, err,
          reason: "the sign-out committed; the signed-out device's wake registration was left in place",
        });
      }
      await this.pruneDeviceGrants(asTx(owner), [familyId]).catch(() => {
        authLog.error("auth_logout_device_grant_prune_failed", { requestId: ctx.requestId });
      });
    }
    return { familyIds: [...named.keys()] };
  }

  /** Verify the departed cookie session before a serialized browser clear. */
  async assertBrowserLogout(
    expectedFamily: string,
    { access, refresh }: {
      access: { digest: string; db: ContextDb } | null;
      refresh: { digest: string; db: ContextDb } | null;
    },
  ): Promise<void> {
    const [accessSession] = access
      ? await bridgeTx(access.db).select({ familyId: sessions.familyId, revokedAt: sessions.revokedAt })
        .from(sessions).where(eq(sessions.accessTokenHash, access.digest)).limit(1)
      : [];
    const [row] = refresh
      ? await bridgeTx(refresh.db).select({ familyId: refreshTokens.familyId, revokedAt: refreshTokens.revokedAt })
        .from(refreshTokens).where(eq(refreshTokens.tokenHash, refresh.digest)).limit(1)
      : [accessSession];
    if (row?.familyId !== expectedFamily || row.revokedAt === null
      || (accessSession && (accessSession.familyId !== expectedFamily || accessSession.revokedAt === null))) {
      throw new ServiceError("session_mismatch", 409, "the browser session changed");
    }
  }

  /**
   * Rotate a refresh token. `concurrentGrace` is opt-in, OFF by default, and only the COOKIE
   * surface passes it: several tabs read one `tf_refresh` and present it at once, so a benign
   * duplicate is structural there — native/bearer and the OAuth grant rotate serially and keep
   * the strict RFC 9700 §4.14.2 response. `surface` rides the same branch and chooses the
   * LIFETIME — independent, because the two axes have opposite strict ends; omitting it means the
   * shorter cookie window: a forgetful caller is short-changed, never over-served. The lifetime
   * follows the BRANCH this presentation arrived on: moving a cookie to the body branch means
   * already holding it, and a holder can rotate for ever on its own branch anyway.
   */
  async refresh(
    ctx: ServiceContext,
    b: { refreshToken?: string; attemptId?: string },
    opts: {
      concurrentGrace?: boolean; surface?: SessionSurface; expectedAccount?: string; expectedFamily?: string;
    } = {},
  ): Promise<{ tokens?: OAuthTokens }> {
    const token = b.refreshToken;
    if (!token) throw new ServiceError("refresh_missing", 401, "missing refresh token");
    // `opts.surface` is passed STRAIGHT THROUGH, undefined included: the one default lives in
    // `surfaceTtls`, so there is no second place for the two to drift apart. `attemptId` is read
    // at this door, BEFORE the rotation, so a malformed one refuses without consuming anything.
    const tokens = await this.rotateRefresh(
      ctx, token, opts.concurrentGrace === true, opts.surface, readAttemptId(b.attemptId), opts,
    );
    return { tokens };
  }

  /**
   * Mint the session a pairing-token redeem establishes — the `claimDesktopLink` tail as a seam,
   * so pairing reuses this machinery. The BURN is not here: single-use, TTL and revocation were
   * decided by the pairing table's one atomic UPDATE. Three differences from the desktop-link
   * tail: the device row carries the TOKEN's mint-time label, which makes revocation aimable;
   * `kind` is the REDEEMER's declaration and names the DEVICE ROW only (closed set) — never the
   * TTL surface: the mint pins `surface: "native"`, the bearer reality; and `twofaAt: null` — a
   * pairing token lives up to five minutes, past what a step-up argument proves. NULL fails
   * step-up closed, so pairing cannot beget pairing. The one bounded exception is a phone app's handoff to its
   * sibling on the same phone (`mintAppHandoff`): it costs the minter its refresh token, and the device it makes
   * records its parent (`handedOffFrom`), so a sweep or a take-back of the parent ends it too.
   */
  async establishPairedDevice(
    ctx: ServiceContext, b: { userId: string; label: string; kind: PairedDeviceKind; handedOffFrom?: string | null; calendarOnly?: boolean },
  ): Promise<{ tokens: OAuthTokens }> {
    // The runtime whitelist behind the type, for JavaScript callers and wire input — the same
    // division `mintPairingToken` establishes for its grant.
    if (typeof b.kind !== "string" || !PAIRED_DEVICE_KINDS.has(b.kind)) {
      throw new ServiceError("validation_failed", 400,
        `device kind must be one of ${[...PAIRED_DEVICE_KINDS].map((k) => `"${k}"`).join(", ")}`);
    }
    const db = asTx(ctx);
    const user = await this.loadUser(db, b.userId);
    const [dev] = await db.insert(devices).values({
      accountId: user.accountId, userId: user.id, kind: b.kind,
      label: b.label, ip: ctx.ip ?? "", handedOffFrom: b.handedOffFrom ?? null,
    }).returning();
    const established = await this.establish(ctx, user, {
      // The declared kind rides on the DEVICE ROW above; the lifetime surface is pinned to the
      // bearer transport this redeem answers with — see the kind bullet in the header.
      kind: b.kind, deviceId: dev!.id, twofaAt: null, surface: "native",
      calendarOnly: b.calendarOnly,
      // The sibling app on the same phone: no new device to the person.
      expected: Boolean(b.handedOffFrom),
    });
    // The bearer pair and nothing else — `claimDesktopLink`'s shape, for its reasons.
    return { tokens: established.tokens! };
  }

  // ── Sessions, devices & step-up ─────────────────────────────────────────────

  async listDevices(ctx: ServiceContext): Promise<{ items: Device[] }> {
    const userId = this.requireUser(ctx);
    const db = asTx(ctx);
    const rows = await db.select().from(sessions)
      .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)))
      // Last used first: the pane reads "last activity" off the first browser session of the list.
      .orderBy(desc(sessions.lastSeenAt), desc(sessions.createdAt));
    const items: Device[] = [];
    for (const s of rows) {
      const dev = s.deviceId
        // scoped-by: s.deviceId comes from this user's own sessions rows read just above
        ? (await db.select().from(devices).where(eq(devices.id, s.deviceId)).limit(1))[0]
        : undefined;
      items.push({
        id: s.deviceId ?? s.id,
        kind: (dev?.kind as Device["kind"]) ?? "web",
        label: dev?.label ?? "",
        createdAt: s.createdAt.toISOString(),
        lastSeenAt: s.lastSeenAt.toISOString(),
        ip: dev?.ip ?? "",
        current: ctx.sessionId === s.id,
        // A device row means a NAMED device (a pairing redeem's mint, the desktop's macos
        // claim) — the sidecar's launch-session discriminator, promoted to the projection so
        // a client can pin the current session, list named devices individually, and collapse
        // the plain-browser remainder without guessing from labels.
        named: dev != null,
        pushToken: null,
      });
    }
    return { items };
  }

  /**
   * The auth-event trail, READ — the query half of the {@link audit} hook below, and it answers
   * the same truth: the lifecycle half records no auth events (no `auth_events` table exists on
   * a mail-only store), so the trail it can honestly report is empty. `AuthService` overrides
   * this with the real read, exactly as it overrides the write. A refusal here would be wrong in
   * both spellings: a 500 says the host is broken, a 404 says the route is absent — and the
   * desktop-host door mounts `GET /auth/audit` whole, where "nothing has been recorded" is a
   * fact about the tier, not a fault.
   */
  async listAudit(
    ctx: ServiceContext, _opts: { cursor?: string; limit?: number } = {},
  ): Promise<{ items: AuthAuditEvent[]; nextCursor: string | null }> {
    this.requireUser(ctx);
    return { items: [], nextCursor: null };
  }

  /**
   * `opts.requireStepUp` — only the exact boolean `false` skips the gate (an absent value must
   * never relax it), and exactly one caller passes it: the desktop's own stdio door, where the
   * machine's login IS the step-up (the per-launch bearer never leaves the shell) and where the
   * launch session's boot-time factor stamp would otherwise refuse every revocation from five
   * minutes after launch — leaving a paired credential with NO take-back path, which is the one
   * thing that makes offering a pairing unsafe. The hosted route (`DELETE /devices/:id`) passes
   * nothing and keeps the real gate.
   */
  async revokeDevice(
    ctx: ServiceContext, deviceId: string, opts: { requireStepUp?: boolean } = {},
  ): Promise<void> {
    const userId = this.requireUser(ctx);
    if (opts.requireStepUp !== false) await this.requireStepUp(ctx);
    // The id the list exposed: the device id for a NAMED device, the session's OWN id for a
    // device-less one (`listDevices` has always published `s.deviceId ?? s.id`). The second
    // arm used to be missing, and its absence was a FALSE SUCCESS: revoking a device-less row
    // matched zero sessions, audited `device_revoked`, answered 204 — and the "revoked"
    // session's next request still worked. The session-id arm is narrowed to
    // `isNull(deviceId)` so a session id can never be a side door around the device
    // predicate, and both arms stay user-scoped: nothing of anybody else's is reachable.
    const preds = [
      eq(sessions.userId, userId),
      isNull(sessions.revokedAt),
      or(eq(sessions.deviceId, deviceId), and(eq(sessions.id, deviceId), isNull(sessions.deviceId)))!,
    ];
    // The shared core: fenced, in id order, the pending grants voided around the claim.
    // A take-back in Devices ends what this device handed its sign-in to, transitively.
    const { revoked } = await this.revokeClaimedSessions(ctx, userId, preds, ctx.now(), { handedOffFrom: deviceId });
    if (revoked > 0) {
      // The take-back has committed: the device is stamped and the account's other clients are told
      // (`device-doorbell.ts`). Only here: no other ending of a session is a take-back in Devices.
      await ringDeviceRevoked(ctx, { accountId: ctx.accountId, userId, deviceId });
      return;
    }
    // The core audits a claim; a revoke that matched nothing is still written down, as it always was.
    const db = asTx(ctx);
    const u = await this.loadUser(db, userId);
    await this.audit(db, u, "device_revoked", undefined, ctx);
  }

  /**
   * Revoke every DEVICE-LESS full session of the caller except its own — "sign out all other web
   * sessions". The scope is structural, never a label: `device_id IS NULL` is what a plain
   * browser sign-in is, so a paired device can never be swept however labeled. The caller
   * survives twice — its session id AND its family are excluded — and the `scope = 'full'` pin
   * keeps the predicate exact. Step-up gated: mass sign-out is device revocation in effect. NOT
   * mounted on the desktop-host door — there the device-less non-current session IS the host's
   * launch session, which a remote viewer must never kill; `desktop-host.test.ts` censuses the
   * absence.
   */
  async revokeWebSessions(
    ctx: ServiceContext, opts: { olderThanDays?: number } = {},
  ): Promise<{ revoked: number }> {
    const userId = this.requireUser(ctx);
    assertWebSessionAge(opts.olderThanDays);
    await this.requireStepUp(ctx);
    const db = asTx(ctx);
    const now = ctx.now();
    const current = ctx.sessionId
      ? (await db.select({ familyId: sessions.familyId }).from(sessions)
        .where(eq(sessions.id, ctx.sessionId)).limit(1))[0]
      : undefined;
    const preds = [
      eq(sessions.userId, userId),
      isNull(sessions.deviceId),
      eq(sessions.scope, "full"),
      isNull(sessions.revokedAt),
    ];
    if (ctx.sessionId) preds.push(ne(sessions.id, ctx.sessionId));
    if (current) preds.push(ne(sessions.familyId, current.familyId));
    // THE AGE CUTOFF IS ADDITIVE, NEVER A REPLACEMENT: absent means the whole device-less
    // remainder, which is what the person's "sign out everywhere else" press means and must keep
    // meaning. Present, it narrows by `last_seen_at` — `notNull` with a `defaultNow()`, so every
    // row has one and there is no NULL arm to decide. A typed column comparison rather than a raw
    // `sql` fragment: the two drivers disagree on serializing a bound timestamp into one.
    if (opts.olderThanDays !== undefined) {
      preds.push(lt(sessions.lastSeenAt, new Date(now.getTime() - opts.olderThanDays * DAY_MS)));
    }
    // The count alone: this is the route's answer, and the family ids are not the browser's.
    const { revoked } = await this.revokeClaimedSessions(ctx, userId, preds, now);
    return { revoked };
  }

  /**
   * Claim every session matching `preds` and sweep their refresh families, in ONE transaction.
   * The shared core behind the revocations — a device, "sign out all other web sessions" and the
   * credential-change rule below — because two hand-written claim-and-sweep pairs agree until
   * one is edited. `familyIds` names what was swept, for a hosted caller that prunes by family.
   * The user row is taken first ({@link lockUserRow}), as every grant mint takes it, then the user's
   * pending grants are voided before the claim and again after it ({@link voidPendingGrants}), so a
   * grant row committed before the claim is taken whatever wrote it.
   */
  /*
   * Set-based AND atomic, one measured defect each. Set-based: a per-family loop was 400+ round
   * trips inside a 60-second request — a "Sign out all" that timed out having revoked a PREFIX.
   * Atomic: with the claim committing separately, a failed chunk left sessions revoked and some
   * refresh rows live, and the retry claimed zero rows (`revoked_at IS NULL`) — it could never
   * revisit those families. Families are 1:1 with sessions, so sweeping by the claimed familyIds
   * is `revokeFamily`'s exact reach.
   */
  protected async revokeClaimedSessions(
    ctx: ServiceContext, userId: string, preds: SQL[], now: Date, cascade?: { handedOffFrom: string },
  ): Promise<{ revoked: number; familyIds: string[] }> {
    return this.inTransaction(ctx, async (txCtx) => {
      const tx = asTx(txCtx);
      await lockUserRow(tx, userId);
      await this.voidPendingGrants(tx, userId, now);
      // Locked in id order first, erasure's step-7 order: the claim alone locks in scan order, and
      // the two orders deadlocked over two of one account's sessions.
      await dialect(ctx.db).forUpdate(tx.select({ id: sessions.id }).from(sessions).where(and(...preds)).orderBy(asc(sessions.id)));
      const claimed = await tx.update(sessions)
        .set({ revokedAt: now })
        .where(and(...preds))
        .returning({ familyId: sessions.familyId, deviceId: sessions.deviceId });
      const families = [...new Set(claimed.map((r) => r.familyId))];
      for (let i = 0; i < families.length; i += 500) {
        await tx.update(refreshTokens)
          .set({ revokedAt: now })
          .where(and(
            inArray(refreshTokens.familyId, families.slice(i, i + 500)),
            isNull(refreshTokens.revokedAt),
          ));
      }
      if (cascade && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cascade.handedOffFrom)) {
        families.push(...await this.revokeHandedOff(tx, userId, [cascade.handedOffFrom], now));
      }
      await this.pruneWakeRegistrations(tx, families);
      await this.voidPendingGrants(tx, userId, now);
      if (claimed.length > 0) {
        const u = await this.loadUser(tx, userId);
        await this.audit(tx, u, "device_revoked", undefined, txCtx);
        if (claimed.some((s) => s.deviceId === null)) await this.browsersSignedOut(tx, userId, txCtx);
      }
      return { revoked: claimed.length, familyIds: families };
    }, { fence: { accountId: ctx.accountId, onErased: () => ({ revoked: 0, familyIds: [] }) } });
  }

  /**
   * THE CREDENTIAL-CHANGE RULE: changing or removing an authentication factor signs out every
   * OTHER session of that user, and leaves the caller signed in where it is — its session id AND
   * its family are both excluded, the same way `revokeWebSessions` spares its caller.
   *
   * Removing a second factor is precisely the gesture somebody makes when they believe that
   * factor is compromised, and a ceremony that revoked nothing left every session the factor had
   * minted live and renewable. NOT device-less-scoped like `revokeWebSessions`: a compromised
   * factor signed in wherever it could, so the sweep reaches paired devices too.
   */
  protected async revokeOtherSessions(
    ctx: ServiceContext, userId: string,
  ): Promise<{ revoked: number; familyIds: string[] }> {
    const db = asTx(ctx);
    const now = ctx.now();
    const current = ctx.sessionId
      ? (await db.select({ familyId: sessions.familyId }).from(sessions)
        .where(eq(sessions.id, ctx.sessionId)).limit(1))[0]
      : undefined;
    const preds = [eq(sessions.userId, userId), isNull(sessions.revokedAt)];
    if (ctx.sessionId) preds.push(ne(sessions.id, ctx.sessionId));
    if (current) preds.push(ne(sessions.familyId, current.familyId));
    return this.revokeClaimedSessions(ctx, userId, preds, now);
  }

  /**
   * EVERY LIVE GRANT THAT CAN STILL MINT A SESSION FOR THIS USER, voided: the half of a take-back that
   * revoking sessions does not reach. Called by every revoke door inside its transaction, before its
   * session claim and again after it. The lifecycle half mints one such grant, the device-pair code
   * (its table is on every store), retired the way `revokePairingToken` retires one; `AuthService`
   * adds the Cloud half's. User-wide, never narrowed to the session that minted a grant: most rows
   * do not record one.
   */
  protected async voidPendingGrants(db: Tx, userId: string, now: Date): Promise<void> {
    await db.update(pairingTokens).set({ revokedAt: now }).where(and(
      eq(pairingTokens.createdByUserId, userId),
      // Both grants that mint a session: a pairing's code and a phone app's handoff.
      inArray(pairingTokens.grant, ["device-pair", "app-handoff"]),
      isNull(pairingTokens.consumedAt),
      isNull(pairingTokens.revokedAt),
      gt(pairingTokens.expiresAt, now),
    ));
  }

  /** Throws `step_up_required` unless the current session had a 2FA assertion
   *  within the step-up window. An ENROLLMENT-scoped session can
   *  never satisfy it — asserted on the scope, not merely implied by its NULL
   *  `last_twofa_at`, so the guard does not depend on that column staying NULL. */
  async requireStepUp(ctx: ServiceContext): Promise<void> {
    if (!ctx.sessionId) throw new ServiceError("step_up_required", 403, "recent 2FA re-assertion required");
    const db = asTx(ctx);
    const s = (await db.select().from(sessions).where(eq(sessions.id, ctx.sessionId)).limit(1))[0];
    if (!s || s.revokedAt) throw new ServiceError("unauthorized", 401, "no active session");
    if (s.scope !== "full") throw new ServiceError("step_up_required", 403, "recent 2FA re-assertion required");
    const last = s.lastTwofaAt?.getTime() ?? 0;
    if (ctx.now().getTime() - last > this.cfg.stepUpWindowMs) {
      throw new ServiceError("step_up_required", 403, "recent 2FA re-assertion required");
    }
  }

  // ── Internal: session issuance & refresh rotation ───────────────────────────

  /**
   * `twofaAt` is REQUIRED, and that is the point. This wrote `lastTwofaAt: now` unconditionally,
   * arguing a full session only comes from completed 2FA "(or the PKCE code that one produced)" —
   * and the parenthesis broke it: the PKCE exchange asserts no factor. No safe default, so no
   * default; every call site says which ceremony it is: a factor asserted HERE — `ctx.now()`; an
   * inherited authorization (PKCE or a self-hosted desktop handoff) — the minting or confirming
   * session's real `last_twofa_at`, carried on the row, so a chain of claims cannot renew step-up.
   * Managed desktop handoffs start with NULL and require a new factor.
   * Nothing rotates the stamp forward — a session ages out of step-up on its factor's schedule.
   */
  protected async establish(
    ctx: ServiceContext, user: typeof users.$inferSelect,
    o: {
      method?: AuthAuditEvent["method"]; kind: DeviceKind; ip?: string;
      familyId?: string; deviceId?: string;
      twofaAt: Date | null;
      /**
       * The lifetime surface, when the CALLER's transport decides it rather than the kind.
       * Every ceremony call site omits it and keeps the kind-derived reading below; the one
       * caller that sets it is {@link establishPairedDevice}, whose `kind` is the REDEEMER's
       * anonymous declaration and therefore must not be allowed to choose a window — see its
       * header for the whole argument.
       */
      surface?: SessionSurface;
      calendarOnly?: boolean;
      /** No news to the person: the account's first sign-in, or a phone app's handoff to its sibling. */
      expected?: boolean;
    },
  ): Promise<SessionEstablished> {
    // BEFORE ANY WRITE. This is the single seam every full session is minted through — the
    // first-factor exchange, both 2FA verifies, the recovery code, the native PKCE exchange, the
    // desktop-link claim and the paired device — so the cross-account refusal is asked once here
    // rather than at seven call sites, one of which would eventually be added without it.
    // `revokeEnrollmentSessions` below is a write, so the check precedes it.
    refuseCrossAccountCredential(ctx, user.accountId);
    const cls = installClassOf(o.kind, o.deviceId !== undefined);
    const jar = {
      accessToken: ctx.supersedes || null, marker: ctx.supersedesMarker || null,
      // An install's previous family, named only by a sign-in that is itself an install's.
      install: cls !== null && ctx.supersedesInstall ? { digest: ctx.supersedesInstall, cls } : null,
    };
    if (!jar.accessToken && !jar.marker && !jar.install) return this.mintEstablished(ctx, user, o);
    // THE SUPERSEDE AND THE MINT COMMIT TOGETHER, never as two calls: a new session beside a
    // previous one that still renews is the state this exists to remove. Every carrier is cleared
    // on the inner context so a nested mint cannot run it twice.
    return this.inTransaction({ ...ctx, supersedes: null, supersedesMarker: null, supersedesInstall: null }, async (txCtx) => {
      // A jar or an install that names this person's own earlier session is a device they already used.
      const renews = await this.supersede(asTx(txCtx), txCtx, user, jar, txCtx.now());
      return this.mintEstablished(txCtx, user, { ...o, expected: o.expected === true || renews });
    }, { fence: { accountId: user.accountId } });
  }

  /**
   * A SIGN-IN SUPERSEDES WHAT ITS JAR NAMES — `logout`'s revocation, keyed on the two carriers the
   * browser presented beside the ceremony. The access token: an expired one still names its
   * session; an enrollment token or an unknown hash revokes nothing. The resume marker, which
   * outlives the access cookie: the family whose refresh token it digests, only when that is the
   * signer's own plain browser session. The install's digest, in a desktop's, a phone's or a paired
   * browser's body: only the signer's own family of that same kind of install. The FAMILY goes,
   * not only the row a hash found, so a rotation that lands after this read leaves no live
   * successor; each once, and each of the signer's own written down as a `logout`. Answers whether
   * the device is one the signer used lately: a session of theirs it names still lives, or its
   * install signed itself out ({@link noteOwnSignOut}). One that somebody else signed out is not.
   */
  protected async supersede(
    db: Tx, ctx: ServiceContext, user: typeof users.$inferSelect,
    jar: { accessToken: string | null; marker: string | null; install: { digest: string; cls: InstallClass } | null },
    now: Date,
  ): Promise<boolean> {
    const named = new Map<string, { familyId: string; userId: string; sessionId: string }>();
    const found = { familyId: sessions.familyId, userId: sessions.userId, sessionId: sessions.id };
    let returns = false;
    if (jar.accessToken) {
      const [prev] = await db.select(found).from(sessions)
        .where(and(
          eq(sessions.accessTokenHash, hashToken(jar.accessToken)),
          eq(sessions.scope, "full"),
          isNull(sessions.revokedAt),
        ))
        .limit(1);
      if (prev) named.set(prev.familyId, prev);
    }
    if (jar.marker) {
      // The signer's own sessions only: the marker is a digest the database holds, and reaching
      // another person's family with it would make read access to that database a sign-out lever.
      const [own] = await db.select(found).from(refreshTokens)
        .innerJoin(sessions, eq(sessions.id, refreshTokens.sessionId))
        .where(and(
          eq(refreshTokens.tokenHash, jar.marker),
          eq(sessions.userId, user.id),
          isNull(sessions.deviceId),
          eq(sessions.scope, "full"),
          isNull(sessions.revokedAt),
        ))
        .limit(1);
      if (own) named.set(own.familyId, own);
    }
    if (jar.install) {
      // The hash is unique, so the kind is asked of the one row it finds: the same kind of install's only.
      const [prev] = await db.select({ ...found, kind: devices.kind }).from(refreshTokens)
        .innerJoin(sessions, eq(sessions.id, refreshTokens.sessionId))
        .innerJoin(devices, eq(devices.id, sessions.deviceId))
        .where(and(
          eq(refreshTokens.tokenHash, jar.install.digest),
          eq(sessions.userId, user.id),
          or(eq(sessions.scope, "full"), eq(sessions.scope, "calendar")),
          isNull(sessions.revokedAt),
        ))
        .limit(1);
      if (prev && installClassOf(prev.kind, true) === jar.install.cls) {
        named.set(prev.familyId, { familyId: prev.familyId, userId: prev.userId, sessionId: prev.sessionId });
      } else if (!prev) {
        returns = await this.takeOwnSignOut(db, user, jar.install, now);
      }
    }
    // In session id order, the order every claim of several sessions takes.
    const byId = (a: { sessionId: string }, b: { sessionId: string }): number =>
      (a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0);
    const ended: string[] = [];
    for (const f of [...named.values()].sort(byId)) {
      const { sessions: revoked } = await this.revokeFamily(db, f.familyId, now);
      if (revoked > 0) ended.push(f.familyId);
      if (revoked > 0 && f.userId === user.id) {
        await this.audit(db, user, "logout", undefined, ctx,
          `family=${f.familyId} session=${f.sessionId} by=supersede`);
      }
    }
    await this.pruneWakeRegistrations(db, ended);
    return returns || [...named.values()].some((f) => f.userId === user.id);
  }

  /** `establish`'s writes, after its refusal and inside its supersede when there is one. */
  private async mintEstablished(
    ctx: ServiceContext, user: typeof users.$inferSelect,
    o: Parameters<SessionLifecycle["establish"]>[2],
  ): Promise<SessionEstablished> {
    const db = asTx(ctx);
    const now = ctx.now();
    // A FULL session exists ⇒ no password-only session for this user may still be
    // live. This is the choke point that makes that true: every path to a full
    // session (2FA verify, recovery code, the native PKCE exchange, and the
    // first-factor exchange) closes the enrollment window, not just the one that
    // happened to present an enrollment credential. Consequence used elsewhere: a
    // live enrollment session and a live full session can never coexist for one
    // user, which is why an enrollment session needs no `GET /devices` entry to be
    // revocable.
    await this.revokeEnrollmentSessions(db, user.id, now);
    // The mint picks the SAME surface the device row records, from the one signal that already
    // exists: `kind`. A browser ceremony is `web` and takes the cookie window; the two native
    // doors are `macos` and take the native one. Deriving it rather than adding a second
    // parameter stops a session whose device says "Web" from holding a 400-day credential — one
    // value, both the row and the lifetime read it. Anything that is not `macos` is a browser as
    // far as this decision goes, the strict side per `surfaceTtls`; the platform-qualified
    // desktop kinds deliberately take the strict side too, because on the one seam where they are
    // wire input the declaration must not buy the native window — a caller whose transport really
    // is native pins `o.surface` itself (the desktop-link claim does, as the paired mint always
    // has).
    const ttls = surfaceTtls(this.cfg, o.surface ?? (o.kind === "macos" ? "native" : "cookie"));
    // A device row means a NAMED device, so only a DESKTOP kind auto-mints one — the desktop app
    // really is a device managed by name. The label map is the closed set that may auto-mint:
    // legacy "macos" plus the platform-qualified desktop kinds. A plain web ceremony mints NO
    // row: it used to mint one labeled "Web" per sign-in, flooding the list that exists to make
    // PAIRED devices visible (hundreds of rows on a well-used account) and growing `devices`
    // without bound. The mobile kinds are NOT in the map: a phone arrives only through the
    // pairing redeem, which pre-creates the row and passes `deviceId`. Device-less is also the
    // sidecar's launch session, so `device_id IS NULL` means the same thing on every tier;
    // migration 0061 backfills the historical "Web" rows.
    let deviceId = o.deviceId ?? null;
    const autoLabel = AUTO_MINT_DEVICE_LABELS[o.kind];
    if (!deviceId && autoLabel !== undefined) {
      const [dev] = await db.insert(devices).values({
        accountId: user.accountId, userId: user.id, kind: o.kind,
        label: autoLabel, ip: o.ip ?? ctx.ip ?? "",
      }).returning();
      deviceId = dev!.id;
    }
    const familyId = o.familyId ?? randomUUID();
    const prefix = o.calendarOnly ? CALENDAR_TOKEN_PREFIX : "";
    const accessToken = prefix + generateToken();
    const refreshToken = prefix + generateToken();

    const [session] = await db.insert(sessions).values({
      accountId: user.accountId, userId: user.id, deviceId, familyId,
      // Explicit even though 'full' is the column default: a full session is only
      // ever reached through a completed 2FA (or the PKCE code that one produced,
      // which is now itself gated on one), and that must not depend on a default
      // that could later change.
      scope: o.calendarOnly ? "calendar" : "full",
      accessTokenHash: hashToken(accessToken),
      accessExpiresAt: new Date(now.getTime() + this.cfg.accessTtlMs),
      refreshExpiresAt: new Date(now.getTime() + ttls.refreshTtlMs),
      // The CALLER's answer, never `now` by default — see the header.
      lastTwofaAt: o.twofaAt, lastSeenAt: now,
    }).returning();

    await db.insert(refreshTokens).values({
      accountId: user.accountId, userId: user.id, sessionId: session!.id, familyId,
      tokenHash: hashToken(refreshToken),
      expiresAt: new Date(now.getTime() + ttls.refreshTtlMs),
      // The SERVICE clock, never the column's `defaultNow()`: every stamp the rotation
      // machinery reasons over (`consumed_at`, `expires_at`, the recovery classification's
      // created-vs-consumed comparisons) comes from `ctx.now()`, and mixing the database's
      // clock into one of them makes grace-window arithmetic depend on app↔db skew.
      createdAt: now,
    });

    if (o.method) await this.audit(db, user, "2fa_verified", o.method, ctx);
    await this.audit(db, user, "login", o.method, ctx);
    await this.signInCompleted(db, user, ctx, {
      sessionId: session!.id, named: deviceId !== null, expected: o.expected === true,
    });

    // Reported here and not at the top, so a ceremony that THROWS after the guard never leaves
    // the response labelled with an account whose session was not in the end established. The
    // ROLLBACK half is not this line's doing and was once wrongly claimed here: it belongs to
    // `inTransaction`, which buffers a report made inside a transaction and forwards it only on
    // commit. See ACCOUNT_HEADER in `packages/api/src/app.ts`.
    ctx.noteCredentialAccount?.(user.accountId, familyId);
    return {
      status: "authenticated",
      user: await this.sessionUser(db, user.id),
      tokens: {
        accessToken, refreshToken, tokenType: "Bearer",
        expiresIn: Math.floor(this.cfg.accessTtlMs / 1000),
      },
    };
  }

  /**
   * Revoke EVERY live enrollment-scoped session of a user (the sibling-session fix). Keyed on
   * `user_id + scope`, so siblings minted by separate registrations / re-entry logins
   * die together; the `refresh_tokens` sweep is defensive (an enrollment session never
   * gets a refresh row, and that invariant should not be load-bearing here).
   */
  protected async revokeEnrollmentSessions(db: Tx, userId: string, now: Date): Promise<void> {
    const live = await db.select({ familyId: sessions.familyId }).from(sessions)
      .where(and(
        eq(sessions.userId, userId),
        eq(sessions.scope, "enrollment"),
        isNull(sessions.revokedAt),
      ));
    if (live.length === 0) return;
    await db.update(sessions).set({ revokedAt: now })
      .where(and(
        eq(sessions.userId, userId),
        eq(sessions.scope, "enrollment"),
        isNull(sessions.revokedAt),
      ));
    await db.update(refreshTokens).set({ revokedAt: now })
      .where(and(
        inArray(refreshTokens.familyId, live.map((r) => r.familyId)),
        isNull(refreshTokens.revokedAt),
      ));
  }

  /**
   * Rotate a refresh token — the CLAIM decides, never a read of the token before it. SELECT →
   * check → UPDATE defeats the reuse detection it implements: two concurrent presentations both
   * read `consumed_at === null`, both skip the revoke branch, both mint valid descendants — an
   * attacker who races the legitimate client gets a working session AND leaves the family alive.
   * Same defect class `consumeInvite` avoids, same fix: the claim IS the check — `UPDATE … WHERE
   * consumed_at IS NULL AND revoked_at IS NULL AND expires_at > now RETURNING`. The classification
   * read is deliberately AFTER the failed claim: on the hot path it never runs.
   */
  protected async rotateRefresh(
    ctx: ServiceContext, presented: string, grace: boolean, surface?: SessionSurface,
    attemptId?: string, expected: { expectedAccount?: string; expectedFamily?: string } = {},
  ): Promise<OAuthTokens> {
    const now = ctx.now();
    const tokenHash = hashToken(presented);
    // WHICH ATTEMPT is spending this token — hashed, for the token's own reason: a client-chosen
    // string never sits at rest beside a credential digest. `null` is "this presentation named
    // no attempt", which is what every client before the field sends and what the strict arm has
    // always answered.
    const attemptHash = attemptId === undefined ? null : hashToken(attemptId);
    // Resolved ONCE, and used by both the hot path and the grace path below, so a rotation cannot
    // issue one window while the cap it was checked against belongs to another. An absent
    // `surface` lands on the cookie window — see `surfaceTtls`, which owns that decision.
    const ttls = surfaceTtls(this.cfg, surface);

    // The exact digest identifies a single refresh row before there is an account.
    const [presentedRow] = await bridgeTx(keyedCredentialDb(ctx, tokenHash)).select({
      accountId: refreshTokens.accountId, consumedAt: refreshTokens.consumedAt,
      revokedAt: refreshTokens.revokedAt, expiresAt: refreshTokens.expiresAt,
    }).from(refreshTokens).where(eq(refreshTokens.tokenHash, tokenHash)).limit(1);
    if (!presentedRow) throw new ServiceError("refresh_revoked", 401, "invalid refresh token");
    // A live foreign credential remains unspent. A spent one still reaches reuse
    // classification and revocation, even alongside a session for another account.
    if (!presentedRow.consumedAt && !presentedRow.revokedAt && presentedRow.expiresAt > now) {
      refuseCrossAccountCredential(ctx, presentedRow.accountId);
    }
    const owner = credentialContext(ctx, presentedRow.accountId);
    const db = asTx(owner);

    // ONE COMMIT: the session row, the claim, the checks and the successor. The claim used to
    // autocommit alone, so a fault after it spent the token and minted nothing, and the client's
    // retry of the only token it held was swept as theft. The session row is locked FIRST, the
    // order every writer of a family takes, erasure's step 7 included: a claim before it would
    // hold a token row while waiting for the session, a cycle with each of them. A refusal RETURNS
    // its verdict so its revoke commits; an unclaimed token leaves for the classification below,
    // which runs on the autocommitting handle, because the sweep's fallback there depends on it.
    const outcome = await this.inTransaction(owner, async (txCtx): Promise<HotPathVerdict> => {
      const tx = asTx(txCtx);
      const [session] = await dialect(ctx.db).forUpdate(tx.select().from(sessions)
        .where(eq(sessions.id, tx.select({ id: refreshTokens.sessionId }).from(refreshTokens)
          .where(eq(refreshTokens.tokenHash, tokenHash))))
        .limit(1));
      if (session && (
        (expected.expectedAccount !== undefined && session.accountId !== expected.expectedAccount)
        || (expected.expectedFamily !== undefined && session.familyId !== expected.expectedFamily)
      )) {
        throw new ServiceError("session_mismatch", 409, "the browser session changed");
      }
      const [row] = await tx.update(refreshTokens)
        .set({ consumedAt: now, consumedByAttempt: attemptHash })
        .where(and(
          eq(refreshTokens.tokenHash, tokenHash),
          isNull(refreshTokens.consumedAt),
          isNull(refreshTokens.revokedAt),
          gt(refreshTokens.expiresAt, now),
        ))
        .returning();
      if (!row) return { kind: "unclaimed" };
      // A REVOKED or vanished session refuses, and its family goes with it. A revoker inside a
      // transaction waits on the lock above and then revokes whatever this rotation minted, so
      // what reaches this arm is a revoke that wrote the session row and not yet its tokens.
      // Refusing holds the invariant "a rotation implies a live session".
      if (!session || session.revokedAt != null) {
        await this.revokeFamily(tx, row.familyId, now);
        return { kind: "refused", message: "session is no longer active" };
      }
      // The absolute cap, when a surface has one. Rotation rolls the refresh window forward every
      // time, so a used session renews indefinitely — the decision `config.ts` takes for both
      // shipped surfaces, which set `absoluteTtlMs: null` and never reach this check. It stays,
      // live and enforced, for any surface or deployment that DOES set a ceiling, measured from the
      // SESSION's creation: a per-token measure would be exactly the rolling window this bounds.
      if (ttls.absoluteTtlMs != null
        && now.getTime() - session.createdAt.getTime() > ttls.absoluteTtlMs) {
        await this.revokeFamily(tx, row.familyId, now);
        return { kind: "refused", message: "session has reached its maximum lifetime" };
      }
      return { kind: "minted", tokens: await this.mintRotation(txCtx, tx, row, now, ttls, ctx.accountId) };
    });
    if (outcome.kind === "minted") return outcome.tokens;
    if (outcome.kind === "refused") throw new ServiceError("refresh_revoked", 401, outcome.message);

    // We did not get the row. Why not — and the answer decides whether a family dies.
    const [existing] = await db.select().from(refreshTokens)
      .where(eq(refreshTokens.tokenHash, tokenHash)).limit(1);
    if (!existing) throw new ServiceError("refresh_revoked", 401, "invalid refresh token");
    if ((expected.expectedAccount !== undefined && existing.accountId !== expected.expectedAccount)
      || (expected.expectedFamily !== undefined && existing.familyId !== expected.expectedFamily)) {
      throw new ServiceError("session_mismatch", 409, "the browser session changed");
    }
    if (existing.revokedAt) {
      // A session revoked only after its own window closed (the reaper's) ended by expiry. The two
      // stored stamps decide, never `now`: a sign-out stays revoked however long ago it was.
      const [s] = await db.select({ refreshExpiresAt: sessions.refreshExpiresAt, revokedAt: sessions.revokedAt })
        .from(sessions).where(eq(sessions.id, existing.sessionId)).limit(1);
      if (s?.revokedAt && s.refreshExpiresAt.getTime() <= s.revokedAt.getTime()) {
        throw await this.expiredRefusal(owner, existing, "lapsed");
      }
      throw new ServiceError("refresh_revoked", 401, "invalid refresh token");
    }
    // Reuse detection: a consumed token presented again means it leaked — revoke the WHOLE
    // family. EXCEPT the concurrent rotation, which is not theft: indistinguishable at an
    // INSTANT, distinguishable over TIME. A browser shares one jar across tabs and
    // single-flights refresh only per tab, so two tabs crossing the access expiry present the
    // same `tf_refresh` at once; the loser used to get the family revoked — the "no longer
    // authorized" a user hit by opening a new tab. The distinction keys on TIME-SINCE-CONSUMED,
    // only on the surface with the race (`grace`): within `refreshReuseGraceMs`, on a live
    // family within its cap, a re-presentation is re-rotated off the same family. Older — or
    // ANY re-presentation on a strict surface — is a kept, replayed token: theft, and it
    // revokes. The window is unchanged; the arm CONVERGES — see {@link convergeGrace}.
    if (existing.consumedAt) {
      const consumedMsAgo = now.getTime() - existing.consumedAt.getTime();
      // A RETRY OF AN UNANSWERED ATTEMPT IS NOT A REUSE. A lost rotation response leaves the
      // client holding the OLD token, and its retry was byte-identical to a replay. The claim
      // recorded WHICH attempt spent this row, so a re-presentation naming that attempt is that
      // client finishing its own rotation: bounded by the token's own window and, on the cookie
      // surface, by ONE access window from that rotation, past which the name is ignored and
      // the presentation is an unnamed one (a browser's captured renewal must not outlive the
      // retry it exists for). An id-less presentation never matches an id-less consumption,
      // and USE still beats the id — `replayRotation` refuses a chain that moved on.
      const presentedName = !grace || consumedMsAgo <= this.cfg.accessTtlMs ? attemptHash : null;
      if (presentedName !== null && existing.consumedByAttempt === presentedName
        && existing.expiresAt.getTime() > now.getTime()) {
        const replayed = await this.replayRotation(ctx, existing, presentedName, now, ttls).catch(erasedAsRevoked);
        if (replayed) return replayed;
      }
      if (grace && consumedMsAgo <= this.cfg.refreshReuseGraceMs) {
        const converged = await this.convergeGrace(ctx, existing, now, ttls).catch(erasedAsRevoked);
        if (converged) return converged;
      }
      // The lost-response recovery, past the grace window, cookie surface only. A rotation is
      // two halves: consume + mint, and the response carrying the new token into the jar. When
      // the second half is LOST (lid closed mid-refresh) the jar keeps the OLD token, and its
      // next presentation looked exactly like replayed theft and burned the family. Measured
      // twice, a morning apart: 29.5 minutes after consumption with the successor never used;
      // and 10.1 seconds, 114 ms past the old grace window. No grace width fixes the first
      // shape. The discriminator is USE plus IDLE TIME: a stale jar always holds the family's
      // newest-consumed token, and a tail still unconsumed after a FULL access window means no
      // awake client drives the session. Both conditions live in `recoverLostRotation`;
      // otherwise the presentation falls to the sweep.
      if (grace) {
        const recovered = await this.recoverLostRotation(ctx, existing, now, ttls).catch(erasedAsRevoked);
        if (recovered) return recovered;
      }
      // A CLAIM-KILLED row (`expires_at = consumed_at`) whose kill named NOBODY is refused
      // plainly: a recovery's or a convergence's claim is not a presentation, so a late
      // re-presentation is a double-lost jar or a token already dead, and sweeping would revoke
      // the healthy line just re-established. Only the replay arm names the row it kills, and
      // that row presented under ANOTHER name is a second holder — somebody replayed a captured
      // request, or a late answer landed over the replay's line — so it sweeps, as its own
      // event: the reuse alert reads event names only and must not count it as a stolen token.
      // Within the grace window the arm above has already converged it.
      if (existing.expiresAt.getTime() <= existing.consumedAt.getTime()) {
        if (existing.consumedByAttempt !== null && existing.consumedByAttempt !== presentedName) {
          throw await this.sweepFamily(ctx, existing, now, "refresh_attempt_revoked", "attempt_mismatch");
        }
        throw await this.expiredRefusal(owner, existing, "superseded");
      }
      // The sweep leaves a ROW, and sweep + row are ONE TRANSACTION — with the sweep REDONE
      // ALONE if it cannot commit. It used to leave nothing: the client got 401s and the only
      // record was raw session rows correlated by `revoked_at` after the fact. Both naive forms
      // fail: sequential autocommit can die between the two — a family revoked with NO record,
      // permanently; one transaction ALONE fails the other way — the cookie handler answers any
      // error by CLEARING the session cookies, so the consumed token is never re-presented,
      // while the thief's descendant keeps the compromised family ALIVE. A bookkeeping fault
      // must never veto a security sweep: on commit failure the catch redoes the sweep alone on
      // the autocommitting handle — fail-closed. The base records nothing; the hosted tier
      // writes `auth_events`. The user read is DEFENSIVE.
      throw await this.sweepFamily(ctx, existing, now, "refresh_reuse_revoked");
    }
    throw await this.expiredRefusal(owner, existing, "lapsed");
  }

  /**
   * THE SWEEP, one body for both of its events: the family revoked and the row written in ONE
   * transaction, redone ALONE if it cannot commit (the block above its first call says why).
   * `refresh_attempt_revoked` carries `cause=attempt_mismatch`; `refresh_reuse_revoked` no cause.
   * Only the reuse sweep's refusal names {@link REFRESH_REUSE_CAUSE}: an attempt mismatch is most
   * often one client's own late answer, where "used again from a copy" would be false.
   */
  private async sweepFamily(
    ctx: ServiceContext, existing: typeof refreshTokens.$inferSelect, now: Date,
    event: "refresh_reuse_revoked" | "refresh_attempt_revoked", cause?: "attempt_mismatch",
  ): Promise<ServiceError> {
    const owner = credentialContext(ctx, existing.accountId);
    const db = asTx(owner);
    // The families of the apps this family's device signed in, whichever arm below revoked them: pruned with it.
    let handedOff: string[] = [];
    try {
      await this.inTransaction(owner, async (txCtx) => {
        const tx = asTx(txCtx);
        await this.revokeFamily(tx, existing.familyId, now);
        // What this family's device handed its sign-in to goes with it: a stolen token's children end with the theft.
        handedOff = await this.revokeHandedOff(tx, existing.userId, await this.deviceOfSession(tx, existing.sessionId), now);
        const [reuseUser] = await tx.select().from(users)
          .where(eq(users.id, existing.userId)).limit(1);
        // ` handed_off=<n>` closes the line only where the sweep ended apps this family's device had signed in.
        const detail = `family=${existing.familyId} session=${existing.sessionId}`
          + `${await this.sweepDepth(tx, existing, now)}${cause ? ` cause=${cause}` : ""}`
          + `${handedOff.length > 0 ? ` handed_off=${handedOff.length}` : ""}`;
        await this.audit(tx, reuseUser ?? null, event, undefined, txCtx, detail);
      }, { fence: { accountId: existing.accountId } });
    } catch (err) {
      // An erased account left no family to sweep and no theft to report: the door's plain 401.
      if (isAccountErased(err)) return erasedRefusal();
      // The audit write must not block the security action: reuse still revokes the family.
      await this.revokeFamily(db, existing.familyId, now);
      handedOff = await this.revokeHandedOff(db, existing.userId, await this.deviceOfSession(db, existing.sessionId), now);
    }
    // After the revoke, and never in its way: the refusal and its record stand without the prune.
    try {
      await this.pruneWakeRegistrations(db, [existing.familyId, ...handedOff]);
    } catch {
      /* the row stays until its endpoint dies */
    }
    return new ServiceError("refresh_revoked", 401, "refresh token reuse detected",
      event === "refresh_reuse_revoked" ? { cause: REFRESH_REUSE_CAUSE } : undefined);
  }

  /**
   * The sweep row's evidence, read by nothing: ` depth=<n>`, the family's tokens minted since the
   * presented one was spent (kills left out), and ` tail_age_s=<s>`, the seconds since the newest.
   */
  private async sweepDepth(tx: Tx, existing: typeof refreshTokens.$inferSelect, now: Date): Promise<string> {
    if (existing.consumedAt == null) return "";
    const [shape] = await tx.select({ depth: count(), tailAt: max(refreshTokens.createdAt) })
      .from(refreshTokens)
      .where(and(
        eq(refreshTokens.familyId, existing.familyId),
        ne(refreshTokens.id, existing.id),
        gte(refreshTokens.createdAt, existing.consumedAt),
        or(isNull(refreshTokens.consumedAt), gt(refreshTokens.expiresAt, refreshTokens.consumedAt)),
      ));
    const tailAt = shape?.tailAt ?? null;
    const age = tailAt ? ` tail_age_s=${Math.max(0, Math.floor((now.getTime() - tailAt.getTime()) / 1000))}` : "";
    return ` depth=${Number(shape?.depth ?? 0)}${age}`;
  }

  /**
   * The `refresh_expired` refusal, recorded: `cause=lapsed` for a rolling window that closed, and
   * `cause=superseded` for a row a newer line killed, which a jar holds when a late answer landed over
   * the live one. Best effort: the refusal is the verdict, and a bookkeeping fault never turns it into
   * a 500. The row names the family and session, never a token.
   */
  private async expiredRefusal(
    ctx: ServiceContext, row: typeof refreshTokens.$inferSelect, cause: "lapsed" | "superseded",
  ): Promise<ServiceError> {
    try {
      const db = asTx(ctx);
      const [user] = await db.select().from(users).where(eq(users.id, row.userId)).limit(1);
      await this.auditOnce(db, user ?? null, "refresh_expired", ctx,
        `family=${row.familyId} session=${row.sessionId} cause=${cause}`, `family=${row.familyId} `,
        this.cfg.accessTtlMs);
    } catch {
      /* the refusal stands without its row */
    }
    return new ServiceError("refresh_expired", 401, "refresh token expired");
  }

  /**
   * Insert the next refresh token of a family and slide its session's windows forward. The ONE
   * writer of a rotation, shared by the hot path and the grace path so the two can never drift.
   * `base` is whichever row named the family; the new token inherits the SAME account, user,
   * session and family — a rotation never starts a new family, which keeps an absolute ceiling
   * (measured from `sessions.created_at`) real. `ttls` is RESOLVED BY THE CALLER: this one writer
   * re-issues `expires_at` from `now` on every rotation, from the same resolution `rotateRefresh`
   * checked its cap against — so the cookie surface cannot be handed the native window by a path
   * that resolved once and re-read the config later.
   */
  private async mintRotation(
    ctx: ServiceContext,
    db: Tx,
    base: { accountId: string; userId: string; sessionId: string; familyId: string; tokenHash: string },
    now: Date,
    ttls: SurfaceTtls,
    sessionAccountId: string,
  ): Promise<OAuthTokens> {
    // Every arm mints here, the ones answering a SPENT token included: the throw rolls back the
    // arm's claim, its kills and its row, so another account's line is left as it was.
    refuseCrossAccountCredential({ accountId: sessionAccountId }, base.accountId);
    const prefix = base.tokenHash.startsWith(CALENDAR_TOKEN_PREFIX) ? CALENDAR_TOKEN_PREFIX : "";
    const newRefresh = prefix + generateToken();
    const newAccess = prefix + generateToken();
    await db.insert(refreshTokens).values({
      accountId: base.accountId, userId: base.userId, sessionId: base.sessionId, familyId: base.familyId,
      tokenHash: hashToken(newRefresh),
      expiresAt: new Date(now.getTime() + ttls.refreshTtlMs),
      // The service clock, for `establish`'s exact reason: the recovery classification
      // compares this stamp against consumption stamps that all come from `ctx.now()`.
      createdAt: now,
    });
    await db.update(sessions).set({
      accessTokenHash: hashToken(newAccess),
      accessExpiresAt: new Date(now.getTime() + this.cfg.accessTtlMs),
      // ROLLED, not left to rot. `sessions.refresh_expires_at` was written once at login and
      // never touched again, so after the first rotation it described a token that no longer
      // existed — a column that reads like a fact and is not one. Nothing enforces it today;
      // it is kept truthful so that anything which starts to (a reaper, the admin console)
      // is reading the real window rather than a stale one. It re-issues from `now` on EVERY
      // rotation, which is the observable half of "rolling".
      refreshExpiresAt: new Date(now.getTime() + ttls.refreshTtlMs),
      lastSeenAt: now,
    }).where(eq(sessions.id, base.sessionId));

    // THE ROTATION'S SUCCESS TAIL — every one of `rotateRefresh`'s return paths (the hot path,
    // the concurrent-rotation grace, and the recovery arm) funnels through here, so the account
    // the presented credential belongs to is reported once rather than at five returns.
    //
    // Reporting here is not the same as reporting it to the REQUEST: the recovery arm runs inside
    // `inTransaction`, which buffers this and forwards it only once the transaction commits. A
    // rolled-back mint therefore names nobody. That indirection is the whole reason the buffer
    // exists — see `inTransaction`.
    ctx.noteCredentialAccount?.(base.accountId, base.familyId);
    return {
      accessToken: newAccess, refreshToken: newRefresh, tokenType: "Bearer",
      expiresIn: Math.floor(this.cfg.accessTtlMs / 1000),
    };
  }

  /**
   * ONE LIVE TAIL, however many presentations of one consumed token arrive inside the window —
   * {@link replayRotation}'s shape, on the cookie surface. This MINTED per presentation, so five
   * retries of one lost answer left six live credentials on one family: five orphans nobody
   * holds, none of them ever colliding with the reuse detector. Now each presentation consumes
   * whatever live tails the family has — kill-stamped `expires_at = consumed_at`, so a
   * convergence never reads as a spend to {@link recoverLostRotation} — and mints one
   * replacement, under the session lock. The LAST answer is the live one, which the shared jar
   * keeps. `null` only where the session is gone or capped, as before.
   */
  private async convergeGrace(
    ctx: ServiceContext,
    existing: typeof refreshTokens.$inferSelect,
    now: Date,
    ttls: SurfaceTtls,
  ): Promise<OAuthTokens | null> {
    return this.inTransaction(credentialContext(ctx, existing.accountId), async (txCtx) => {
      const tx = asTx(txCtx);
      const [session] = await dialect(ctx.db).forUpdate(tx.select().from(sessions)
        .where(eq(sessions.id, existing.sessionId)).limit(1));
      // The reading this arm has always taken: live session, inside any absolute cap.
      const renewable = session != null && session.revokedAt == null
        && (ttls.absoluteTtlMs == null
          || now.getTime() - session.createdAt.getTime() <= ttls.absoluteTtlMs);
      if (!renewable) return null;
      // Unbounded by design: it consumes every live tail it finds, not the one row it expected.
      // The hot path takes this lock before its claim and mints under it, so a herd serializes
      // here and the family rests on the one tail the last of it mints.
      await tx.update(refreshTokens)
        .set({ consumedAt: now, expiresAt: now })
        .where(and(
          eq(refreshTokens.familyId, existing.familyId),
          isNull(refreshTokens.consumedAt),
          isNull(refreshTokens.revokedAt),
        ));
      // Audited IN the convergence's transaction, {@link replayRotation}'s rule and for its
      // reason: a spent token buying a credential is never invisible, and a bookkeeping fault
      // rolls the convergence back rather than admitting it silently. The same event as the
      // native arm's — one name for one act, which is what the replay alert rule counts.
      const [user] = await tx.select().from(users)
        .where(eq(users.id, existing.userId)).limit(1);
      await this.audit(tx, user ?? null, "refresh_replayed", undefined, txCtx,
        `family=${existing.familyId} session=${existing.sessionId} surface=cookie`);
      return this.mintRotation(txCtx, tx, existing, now, ttls, ctx.accountId);
    }, { fence: { accountId: existing.accountId } });
  }

  /**
   * Answer the SAME attempt again — or `null`, which falls through to the arms that sweep.
   *
   * A token store keeps HASHES, so the successor's bytes cannot be handed back twice. What is
   * idempotent is the LINE: one attempt converges on one live tail however often its answer is
   * lost, because every replay consumes the tail it finds and mints its replacement under the
   * session lock. The tail is KILL-STAMPED (`expires_at = consumed_at`), not a PRESENTATION —
   * {@link recoverLostRotation}'s classifier reads that stamp. USE BEATS THE ID: a chain that
   * moved on under another attempt falls to the sweep, as does one with no live tail. Audited.
   */
  private async replayRotation(
    ctx: ServiceContext,
    existing: typeof refreshTokens.$inferSelect,
    attemptHash: string,
    now: Date,
    ttls: SurfaceTtls,
  ): Promise<OAuthTokens | null> {
    return this.inTransaction(credentialContext(ctx, existing.accountId), async (txCtx) => {
      const tx = asTx(txCtx);
      // THE SERIALIZATION POINT, the recovery path's: two retries of one attempt arriving
      // together must not both mint. Inside the lock the tail read and its claim are one view.
      const [session] = await dialect(ctx.db).forUpdate(tx.select().from(sessions)
        .where(eq(sessions.id, existing.sessionId)).limit(1));
      // The grace path's exact `renewable` reading: live session, inside any absolute cap.
      const renewable = session != null && session.revokedAt == null
        && (ttls.absoluteTtlMs == null
          || now.getTime() - session.createdAt.getTime() <= ttls.absoluteTtlMs);
      if (!renewable) return null;
      // USE BEATS THE ID. A chain that moved on under ANOTHER attempt — or under none — means the
      // client DID receive its answer and rotated past it, so this presentation is somebody else
      // holding a captured wire, and it belongs to the sweep. Read in the lock, against every row
      // consumed at or after the presented one; this arm's own kill-stamps carry `attemptHash`,
      // so repeated retries of one attempt never trip it. `>=` and not-self: two rotations can
      // land in one millisecond (the recovery path's reading, and for its reason). A real spend
      // (`expires_at > consumed_at`) under the SAME name moved on too: a jar that reused its name.
      const movedOn = await tx.select({ id: refreshTokens.id }).from(refreshTokens)
        .where(and(
          eq(refreshTokens.familyId, existing.familyId),
          ne(refreshTokens.id, existing.id),
          isNotNull(refreshTokens.consumedAt),
          gte(refreshTokens.consumedAt, existing.consumedAt!),
          or(isNull(refreshTokens.consumedByAttempt),
            ne(refreshTokens.consumedByAttempt, attemptHash),
            gt(refreshTokens.expiresAt, refreshTokens.consumedAt)),
        ))
        .limit(1);
      if (movedOn.length > 0) return null;
      const [tail] = await tx.update(refreshTokens)
        .set({ consumedAt: now, expiresAt: now, consumedByAttempt: attemptHash })
        .where(and(
          eq(refreshTokens.familyId, existing.familyId),
          isNull(refreshTokens.consumedAt),
          isNull(refreshTokens.revokedAt),
        ))
        .returning();
      if (!tail) return null;
      // Audited IN the claim's transaction, the recovery arm's rule: no re-admission without its
      // row, and a bookkeeping fault rolls the claim back rather than re-admitting silently. The
      // attempt id is the client's own string and is NOT in the row — `family=` and `session=`
      // are what an investigation joins on.
      const [user] = await tx.select().from(users)
        .where(eq(users.id, existing.userId)).limit(1);
      await this.audit(tx, user ?? null, "refresh_replayed", undefined, txCtx,
        `family=${existing.familyId} session=${existing.sessionId}`);
      return this.mintRotation(txCtx, tx, tail, now, ttls, ctx.accountId);
    }, { fence: { accountId: existing.accountId } });
  }

  /**
   * Re-admit a stale cookie presentation whose family's tail was NEVER USED and whose client has
   * been GONE for a full access window — the lost-response client — or answer `null`, into the
   * reuse sweep. An unconsumed successor alone is not proof (the NORMAL state between rotations),
   * so recovery also requires consumption MORE than one access window ago: an awake client's
   * traffic forces rotation at expiry. The residual is the ambiguity itself: a thief replaying
   * during that exact sleep is re-admitted — audited (`refresh_recovered`), consuming the dormant
   * tail. Bounded six ways: family-, time-, idle-, use-bound (in the session lock), single-winner
   * (`FOR UPDATE`), cookie-only. A FAULT is neither answer — rethrown; see the catch.
   */
  private async recoverLostRotation(
    ctx: ServiceContext,
    existing: typeof refreshTokens.$inferSelect,
    now: Date,
    ttls: SurfaceTtls,
  ): Promise<OAuthTokens | null> {
    const consumedAt = existing.consumedAt!;
    // The presented token's own window still stands — a rotation re-issues `expires_at` from
    // its mint, so this bounds recovery at one rolling refresh window after the loss.
    if (existing.expiresAt.getTime() <= now.getTime()) return null;
    try {
      return await this.inTransaction(credentialContext(ctx, existing.accountId), async (txCtx) => {
        const tx = asTx(txCtx);
        // THE SERIALIZATION POINT: the session row, locked for the whole sequence. Without
        // it, the descendant check raced the claim — a legitimate rotation could consume the
        // tail between the read and the write, and both interleavings handed the stale
        // presenter a mint despite a spent descendant. Every recovery of this
        // family queues here; the classification below runs on a serialized view.
        const [session] = await dialect(ctx.db).forUpdate(tx.select().from(sessions)
          .where(eq(sessions.id, existing.sessionId)).limit(1));
        // The grace path's exact `renewable` reading: live session, inside any absolute cap.
        const renewable = session != null && session.revokedAt == null
          && (ttls.absoluteTtlMs == null
            || now.getTime() - session.createdAt.getTime() <= ttls.absoluteTtlMs);
        if (!renewable) return null;
        // Use-bound, in-lock: what happened after the presented token was consumed? `>=` and
        // not-self: two rotations can land in one millisecond. Three facts, each closing a
        // measured hole: SPENDS are real presentations only (`expires_at > consumed_at` — the
        // claim stamps killed rows with `expires_at = consumed_at`, and without that kill-stamps
        // read as live use; a pg test watched a healthy family get swept); the verdict keys on
        // the OLDEST spend (one stale spend proves the chain continued, whatever the latest
        // rotation's freshness); LATE MINTS — rows created more than a grace window after the
        // presented token's cohort — can only be recovery mints, making recovery SINGLE-USE per
        // token. Both evidence sets are always read and ANY old evidence dominates: a fresh spend
        // winning would re-admit a once-recovered token timed near a healthy rotation.
        const classify = async (): Promise<"quiet" | "racer" | "used"> => {
          const [oldestSpend] = await tx.select().from(refreshTokens)
            .where(and(
              eq(refreshTokens.familyId, existing.familyId),
              ne(refreshTokens.id, existing.id),
              isNotNull(refreshTokens.consumedAt),
              gte(refreshTokens.consumedAt, consumedAt),
              gt(refreshTokens.expiresAt, refreshTokens.consumedAt),
            ))
            .orderBy(refreshTokens.consumedAt).limit(1);
          const [oldestLateMint] = await tx.select().from(refreshTokens)
            .where(and(
              eq(refreshTokens.familyId, existing.familyId),
              // NOT-SELF, like the spends query: a presented row whose own `created_at` sits
              // ahead of its consumption stamp (clock skew between the minting request and
              // the rotating one) must never classify as its own late mint.
              ne(refreshTokens.id, existing.id),
              gt(refreshTokens.createdAt,
                new Date(consumedAt.getTime() + this.cfg.refreshReuseGraceMs)),
            ))
            .orderBy(refreshTokens.createdAt).limit(1);
          const fresh = (at: Date): boolean =>
            now.getTime() - at.getTime() <= this.cfg.refreshReuseGraceMs;
          const verdicts: Array<"racer" | "used"> = [];
          if (oldestSpend?.consumedAt) verdicts.push(fresh(oldestSpend.consumedAt) ? "racer" : "used");
          if (oldestLateMint) verdicts.push(fresh(oldestLateMint.createdAt) ? "racer" : "used");
          if (verdicts.includes("used")) return "used";
          return verdicts.length > 0 ? "racer" : "quiet";
        };
        const verdict = await classify();
        if (verdict === "racer") {
          // Every spend after the presented token happened instants ago: the concurrent-
          // recovery loser, or a stale presenter colliding with the one live rotation. It
          // converges exactly like a grace-loser — the shared jar takes whichever cookie
          // lands last.
          return this.mintRotation(txCtx, tx, existing, now, ttls, ctx.accountId);
        }
        if (verdict === "used") return null;   // a second holder in real use: the sweep's case
        // IDLE-BOUND: nothing was spent since — but that is only evidence of a lost response
        // once a full access window has passed (see the header). Inside it, refuse.
        if (now.getTime() - consumedAt.getTime() <= this.cfg.accessTtlMs) return null;
        // THE CLAIM: kill the dormant tail, leaving exactly one live line (the mint below).
        // `expires_at = consumed_at` is the kill's SIGNATURE, chosen because it is
        // self-describing rather than a flag: an expired token IS dead on every path. It is
        // what lets `classify` above tell kills from spends, it keeps a killed row's
        // within-grace presentation converging through the ordinary grace arm (that arm never
        // reads expiry — the crossrace pg test's delivered-tail case), and it routes a LATE
        // presentation of a killed row to the plain-401 arm in `rotateRefresh` instead of the
        // sweep — a kill names no second holder of the family's real chain.
        const claimed = await tx.update(refreshTokens)
          .set({ consumedAt: now, expiresAt: now })
          .where(and(
            eq(refreshTokens.familyId, existing.familyId),
            isNull(refreshTokens.consumedAt),
            isNull(refreshTokens.revokedAt),
          ))
          .returning({ id: refreshTokens.id });
        if (claimed.length === 0) {
          // The tail vanished between the classification and the claim. Every writer that spends
          // a tail takes this session lock first, the hot path included, so this arm is defensive:
          // it reclassifies rather than falls through, because `null` here would flow into the
          // reuse sweep and revoke the very family whose rotation just succeeded, and the cookie
          // handler would clear the jar that rotation had just refilled. A fresh spend converges;
          // anything else is genuinely the sweep's case (no live tip at all).
          return (await classify()) === "racer"
            ? this.mintRotation(txCtx, tx, existing, now, ttls, ctx.accountId)
            : null;
        }
        // Audited IN the claim's transaction: no recovery without its row while the
        // bookkeeping works, and a bookkeeping fault rolls the claim back — never a silent
        // re-admission, and never the sweep either: the catch below rethrows it, so the caller
        // hears about the fault and the family survives it.
        const [user] = await tx.select().from(users)
          .where(eq(users.id, existing.userId)).limit(1);
        await this.audit(tx, user ?? null, "refresh_recovered", undefined, txCtx,
          `family=${existing.familyId} session=${existing.sessionId}`);
        return this.mintRotation(txCtx, tx, existing, now, ttls, ctx.accountId);
      }, { fence: { accountId: existing.accountId } });
    } catch (err) {
      /*
       * A FAULT IS NOT A REPLAY. This answered `null` for every thrown value, and `null` here
       * falls into the reuse sweep below the call — so a driver error or a lock timeout inside
       * the recovery revoked the family and told the person their token had been stolen. An
       * erased account is not a replay either: the fence's refusal goes back to the door, which
       * answers it as its plain 401. Only a refusal of the SESSION may answer `null`; a refusal of
       * the REQUEST (another account's session, 409) is the door's answer, never the sweep's.
       * Everything else is rethrown: the transaction rolled back, so the presented token, the
       * dormant tail and the family are exactly as they were.
       */
      if (isAccountErased(err)) throw err;
      if (classifyRefreshFailure(err) === "session_refused") return null;
      throw err;
    }
  }

  /** The device a session belongs to, as a frontier for {@link revokeHandedOff}: none for a device-less session. */
  private async deviceOfSession(db: Tx, sessionId: string): Promise<string[]> {
    const [row] = await db.select({ deviceId: sessions.deviceId }).from(sessions).where(eq(sessions.id, sessionId)).limit(1);
    return row?.deviceId ? [row.deviceId] : [];
  }

  /**
   * EVERY LIVE SESSION HANDED OFF FROM THESE DEVICES, AND FROM THEIRS, revoked with their refresh rows: a phone app's
   * sibling (`mintAppHandoff`) is ended by a reuse sweep or a take-back of the device that handed it its sign-in.
   * Breadth first, in id order within each step, with a visited set and no depth cap; answers the families it
   * revoked. Signing out inside an app, a re-pair and a take-back of the child leave the parent alone.
   */
  protected async revokeHandedOff(tx: Tx, userId: string, from: readonly string[], now: Date): Promise<string[]> {
    const visited = new Set(from);
    let frontier = [...from];
    const families: string[] = [];
    while (frontier.length > 0) {
      const next: string[] = [];
      for (let i = 0; i < frontier.length; i += 500) {
        const children = await tx.select({ id: devices.id }).from(devices)
          .where(and(eq(devices.userId, userId), inArray(devices.handedOffFrom, frontier.slice(i, i + 500))))
          .orderBy(asc(devices.id));
        for (const { id } of children) if (!visited.has(id)) (visited.add(id), next.push(id));
      }
      frontier = next;
      for (let i = 0; i < frontier.length; i += 500) {
        const claimed = await tx.update(sessions).set({ revokedAt: now })
          .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt), inArray(sessions.deviceId, frontier.slice(i, i + 500))))
          .returning({ familyId: sessions.familyId });
        families.push(...new Set(claimed.map((r) => r.familyId)));
      }
    }
    for (let i = 0; i < families.length; i += 500) {
      await tx.update(refreshTokens).set({ revokedAt: now })
        .where(and(inArray(refreshTokens.familyId, families.slice(i, i + 500)), isNull(refreshTokens.revokedAt)));
    }
    return families;
  }

  /** {@link AppHandoffAuditor}: a handoff's mint, written to the trail with the minting device and the target's word. */
  async noteAppHandoffIssued(
    ctx: ServiceContext, o: { userId: string; deviceId: string; target: "ohmail" | "ohcal" },
  ): Promise<void> {
    const db = asTx(ctx);
    const user = await this.loadUser(db, o.userId);
    await this.audit(db, user, "app_handoff_issued", undefined, ctx, `device=${o.deviceId} target=${o.target}`);
  }

  /**
   * Revoke a family, and SAY HOW MUCH. The counts are `RETURNING` rows rather than a second read,
   * so they are what this statement actually withdrew and not what a later SELECT happens to see;
   * only the LIVE rows are touched, so a family revoked twice reports zero the second time. Every
   * caller but one ignores the value — the exception is the authorization-code replay, which owes
   * its log line a count it did not make up. SESSIONS FIRST, then tokens — the order every writer
   * of a family takes, erasure's step 7 included — so a revoke racing a rotation waits on the session
   * row and then revokes the successor that rotation committed, rather than holding a token row the
   * rotation waits for.
   */
  protected async revokeFamily(
    db: Tx, familyId: string, now: Date,
  ): Promise<{ sessions: number; refreshTokens: number }> {
    const live = await db.update(sessions).set({ revokedAt: now })
      .where(and(eq(sessions.familyId, familyId), isNull(sessions.revokedAt)))
      .returning({ id: sessions.id });
    const tokens = await db.update(refreshTokens).set({ revokedAt: now })
      .where(and(eq(refreshTokens.familyId, familyId), isNull(refreshTokens.revokedAt)))
      .returning({ id: refreshTokens.id });
    return { sessions: live.length, refreshTokens: tokens.length };
  }

  // ── Internal: user helpers ──────────────────────────────────────────────────

  protected requireUser(ctx: ServiceContext): string {
    if (!ctx.userId) throw new ServiceError("unauthorized", 401, "no active session");
    return ctx.userId;
  }

  protected async loadUser(db: Tx, userId: string): Promise<typeof users.$inferSelect> {
    const u = (await db.select().from(users).where(eq(users.id, userId)).limit(1))[0];
    if (!u) throw new ServiceError("unauthorized", 401, "no such user");
    return u;
  }

  protected async sessionUser(db: Tx, userId: string): Promise<SessionUser> {
    const u = await this.loadUser(db, userId);
    return {
      userId: u.id, accountId: u.accountId, email: u.email, displayName: u.displayName,
      twofaEnrolled: await this.twofaEnrolled(db, userId),
      // A boolean, so `JoinScreen`'s `bootstrap()` derives the verify step from server
      // state like every other step. The timestamp itself stays server-side.
      emailVerified: u.emailVerifiedAt !== null,
    };
  }

  // ── The hosted hooks — see the class header ─────────────────────────────────

  /**
   * Which second factors this user has enrolled. The lifecycle half holds NONE of the factor
   * tables (they are the identity ceremony, cloud-half), so the base answer is all-false — the
   * literal truth on a local install, where the machine's own login is the boundary and
   * `mintLaunchSession` stamps step-up at boot without any factor existing. `AuthService`
   * overrides this with the real reads.
   */
  protected async twofaEnrolled(_db: Tx, _userId: string): Promise<TwofaEnrolled> {
    return { webauthn: false, totp: false, recoveryCodes: false };
  }

  /**
   * The auth event trail. `auth_events` is cloud-half — an operator's investigation surface — and
   * a mail-only store has no such table, so the base records nothing: the same posture as the
   * launch-session mint. `AuthService` overrides this with the real INSERT, so every hosted path
   * writes exactly the rows it always wrote. `detail` is the optional MACHINE half of a row — a
   * short `key=value` string composed from ids the writer already holds; the hosted override
   * stores it in the row's `device` column IN PLACE of the user agent, for events with something
   * more useful to say there. Callers that pass nothing keep the user-agent behaviour byte for
   * byte.
   */
  protected async audit(
    _db: Tx, _user: typeof users.$inferSelect | null,
    _event: AuthAuditEvent["event"], _method: AuthAuditEvent["method"] | undefined, _ctx: ServiceContext,
    _detail?: string,
  ): Promise<void> {
    /* no event table on the lifecycle half — see the doc comment */
  }

  /**
   * An event that can repeat, written at most ONCE per `key` (a prefix of its `device` detail)
   * per `withinMs`: one dead token presented fifty times is one row, not fifty pushing a person's
   * real events out of their own trail. The lifecycle half records nothing; the hosted tier asks
   * its trail first.
   */
  protected async auditOnce(
    db: Tx, user: typeof users.$inferSelect | null, event: AuthAuditEvent["event"], ctx: ServiceContext,
    detail: string, _key: string, _withinMs: number,
  ): Promise<void> {
    await this.audit(db, user, event, undefined, ctx, detail);
  }

  /**
   * The login-throttle reset a completed mint performs. `auth_throttle` is cloud-half and only
   * the ceremony (login, verify) ever INCREMENTS it, so on the lifecycle half there is nothing
   * to reset and the base is a no-op. `AuthService` overrides this with the real UPDATE.
   */
  protected async throttleReset(_db: Tx, _key: string): Promise<void> {
    /* no throttle table on the lifecycle half — see the doc comment */
  }

  /** {@link noteOwnSignOut}, which never keeps a person signed in. */
  private async ownSignOut(db: Tx, which: SQL, now: Date): Promise<void> {
    await this.noteOwnSignOut(db, which, now).catch((err: unknown) => {
      authLog.warn("auth_own_sign_out_not_noted", { err, reason: "the sign-out goes on; the app's next sign-in may be told as new" });
    });
  }

  /**
   * An app signs ITSELF out, told before its session ends: its next sign-in is no news to the person. A session that
   * somebody else ended already (another device, a new password, a stolen token) is not live here and leaves no note.
   */
  protected async noteOwnSignOut(_db: Tx, _which: SQL, _now: Date): Promise<void> {
  }

  /** Whether this install signed itself out lately. The note is used up by the sign-in that asks. */
  protected async takeOwnSignOut(
    _db: Tx, _user: typeof users.$inferSelect, _install: { digest: string; cls: InstallClass }, _now: Date,
  ): Promise<boolean> {
    return false;
  }

  /** Sessions of browsers were ended from another place: what is remembered about them ends too. `AuthService` overrides it. */
  protected async browsersSignedOut(_db: Tx, _userId: string, _ctx: ServiceContext): Promise<void> {
    /* no throttle table on the lifecycle half */
  }

  /** What a completed sign-in owes the throttle, and the person: `AuthService` overrides it. */
  protected async signInCompleted(
    _db: Tx, _user: typeof users.$inferSelect, _ctx: ServiceContext, _made: SignInMade,
  ): Promise<void> {
    /* no throttle table on the lifecycle half */
  }

  /**
   * The wake registrations of session families a revoke ended. Every revoke calls it, inside its
   * transaction where it has one. `push_subscriptions` is cloud-half, so the base deletes nothing;
   * `AuthService` overrides it with the real prune.
   */
  protected async pruneWakeRegistrations(_db: Tx, _familyIds: readonly string[]): Promise<void> {
    /* no push table on the lifecycle half */
  }

  /** The hosted sign-out also discards unfinished mailbox grants for the revoked family. */
  protected async pruneDeviceGrants(_db: Tx, _familyIds: readonly string[]): Promise<void> {
    /* no mailbox grant table on the lifecycle half */
  }

  /**
   * The account this token belonged to, when that account's erasure committed; else `null`.
   * Asked by the session door only for a token that resolved to NOTHING, and only when the client
   * declared it understands the answer. The record is cloud-half (cloud 0043) and a local store
   * erases no accounts, so the base answers null; `AuthService` overrides it with the real read.
   */
  async bearerOfErasedAccount(_db: UnboundDb, _token: string, _now: Date): Promise<string | null> {
    return null;
  }
}

export function makeSessionLifecycle(deps: SessionLifecycleDeps): SessionLifecycle {
  return new SessionLifecycle(deps);
}
