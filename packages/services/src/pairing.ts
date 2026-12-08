import { and, asc, count, eq, gt, inArray, isNull, isNotNull, desc, type SQL } from "drizzle-orm";
import { carryDialect, dialect } from "@trafficflow/db/dialect";
import { type Tx } from "@trafficflow/db";
import { accountOfUser, devices, pairingTokens, refreshTokens, sessions } from "@trafficflow/db";
import { generateToken, hashToken } from "./auth/crypto.js";
import { PAIRED_DEVICE_KINDS, holdLiveSession, lockUserRow, refuseCrossAccountCredential, type PairedDeviceKind } from "./auth/session-lifecycle.js";
import { ringDeviceMade } from "./auth/device-doorbell.js";
import { bridgeTx, credentialContext, keyedCredentialDb, runInTransaction, type ServiceContext } from "./context.js";
import type { OAuthTokens } from "./auth/types.js";
import { ServiceError } from "./errors.js";

/**
 * THE PAIRING-TOKEN LIFECYCLE — mint, list, revoke, redeem — for credentials handed out of band
 * (QR, boot log). `invite` redeems into an email-bound `invites` row (`redeemInviteGrant` decides
 * who starts verified); `device-pair` mints a device-labelled session for the token's CREATOR.
 * Redemption is ONE conditional UPDATE … RETURNING, never SELECT-then-UPDATE — the row lock
 * decides races (`pairing.pg.test.ts`); the GRANT is a conjunct, so a mismatch burns nothing.
 * Entropy defends the public redeem: 256-bit single-use TTL-bounded tokens, UNIQUE hash, no
 * lockout. Every failure is `pairingInvalid`. Rides `./auth` (mail 0059); the invite arm is
 * `pairing-invite.ts`, full barrel only — `auth-entry-census.test.ts` pins it.
 */

export type PairingGrant = "invite" | "device-pair";

/**
 * THE THIRD GRANT, never in {@link GRANTS}: `POST /pair` can neither mint nor redeem it. One phone app's code for its
 * sibling app on the same phone ({@link mintAppHandoff}), bound to the receiver's SHA-256 challenge and to the device
 * of the session that minted it, and redeemed only through {@link redeemAppHandoff}.
 */
export const APP_HANDOFF_GRANT = "app-handoff";
/** Every grant the one burn knows: the two public ones and the handoff. */
type BurnGrant = PairingGrant | typeof APP_HANDOFF_GRANT;
/** A handoff code's lifetime: one switch between two apps on one phone, the receiver's round trip included. */
export const APP_HANDOFF_TTL_MS = 60_000;
/** Handoff codes one person may mint in an hour, and handed-off sessions that may live at once. */
export const APP_HANDOFF_PER_HOUR = 6;
export const APP_HANDOFF_LIVE_MAX = 8;
/** The app a handoff signs in, by its word. */
export type AppHandoffTarget = "ohmail" | "ohcal";
const TARGETS: ReadonlySet<string> = new Set<AppHandoffTarget>(["ohmail", "ohcal"]);
const MOBILE_KINDS: ReadonlySet<string> = new Set<PairedDeviceKind>(["mobile-android", "mobile-ios"]);
const HOUR_MS = 60 * 60_000;

/** Runtime whitelist behind the type, for JavaScript callers and wire input. */
const GRANTS: ReadonlySet<string> = new Set<PairingGrant>(["invite", "device-pair"]);

/**
 * A device-pair code's lifetime, its default and its ceiling at once: the mint is step-up-gated,
 * so a short TTL keeps the redeem near the factor that authorized it, and no app asks for more.
 * Every door that mints one (the hosted and self-host `POST /pair`, the desktop host) reaches
 * `mintPairingToken`, which refuses a longer request rather than clamping it.
 */
export const DEVICE_PAIR_TTL_MS = 5 * 60_000;

/**
 * TTL bounds per grant, in milliseconds. `invite` defaults to 7 days (cap 30): a setup token must
 * survive until the operator reads the boot log; single-use, and the invite it mints is itself
 * email-bound and short-lived. Out-of-bounds requests are REFUSED, never clamped: a clamp hides
 * the caller's bug and ships a credential with a lifetime nobody chose.
 */
export const PAIRING_TTL_BOUNDS: Record<PairingGrant, { defaultMs: number; minMs: number; maxMs: number }> = {
  invite: { defaultMs: 7 * 24 * 60 * 60_000, minMs: 60_000, maxMs: 30 * 24 * 60 * 60_000 },
  "device-pair": { defaultMs: DEVICE_PAIR_TTL_MS, minMs: 60_000, maxMs: DEVICE_PAIR_TTL_MS },
};

/** The minter's words, shown in lists and stamped onto a paired device row. Bounded, not clamped. */
export const PAIRING_LABEL_MAX = 100;

/**
 * At most this many LIVE (unconsumed, unrevoked, unexpired) tokens per creator. The mint is
 * authenticated and step-up-gated, so this is a growth bound rather than an abuse gate: unlike
 * `issueDesktopLink`, which supersedes because at most one handoff code may exist, several live
 * pairing tokens are legitimate (a family invite pending beside a device pair). The bound keys
 * on the CREATOR, so it does not apply to the composition root's ownerless first-boot mint —
 * that path is operator code, not an API caller, and the boot is expected to supersede its own
 * previous setup token rather than accumulate them.
 */
export const PAIRING_LIVE_TOKENS_MAX = 20;

/**
 * How long the email-bound invite minted by an invite-grant redeem lives. Deliberately short:
 * the redeem → register round-trip is one page flow, and the pairing token already carried the
 * waiting. A leaked invite code is email-bound, so this is belt to that braces.
 */
export const PAIRING_INVITE_TTL_MS = 15 * 60_000;

/** The one refusal every failed redeem gets. See the header for why it is one sentence. */
export function pairingInvalid(): ServiceError {
  return new ServiceError(
    "pairing_invalid", 400,
    "That pairing token is not valid. Ask whoever minted it for a fresh one.",
  );
}

const asTx = (ctx: ServiceContext): Tx => bridgeTx(ctx.db);


export interface PairingTokenMinted {
  id: string;
  /** The RAW token. This is the only time it exists on our side; only its sha256 is stored. */
  token: string;
  grant: PairingGrant;
  label: string;
  expiresAt: Date;
}

/**
 * Mint one pairing token and return the raw value ONCE. The creator is `ctx.userId` — the
 * route's session user, or `null` from the standalone server's first-boot mint (invite grant
 * only; a device-pair token without a creator would mint a session for nobody and is refused
 * here rather than discovered unredeemable later).
 */
export async function mintPairingToken(
  ctx: ServiceContext,
  input: { grant: PairingGrant; label?: string | null; ttlSeconds?: number },
): Promise<PairingTokenMinted> {
  const grant = input.grant;
  if (typeof grant !== "string" || !GRANTS.has(grant)) {
    throw new ServiceError("validation_failed", 400, 'grant must be "invite" or "device-pair"');
  }
  const createdByUserId = ctx.userId ?? null;
  if (grant === "device-pair" && createdByUserId === null) {
    throw new ServiceError(
      "validation_failed", 400,
      "a device-pair token needs a signed-in creator: its redeem mints a session for that user",
    );
  }

  const label = typeof input.label === "string" ? input.label.trim() : "";
  if (label.length > PAIRING_LABEL_MAX) {
    throw new ServiceError("validation_failed", 400, `label must be at most ${PAIRING_LABEL_MAX} characters`);
  }

  const bounds = PAIRING_TTL_BOUNDS[grant];
  let ttlMs = bounds.defaultMs;
  if (input.ttlSeconds !== undefined) {
    const s = input.ttlSeconds;
    if (typeof s !== "number" || !Number.isFinite(s) || !Number.isInteger(s)) {
      throw new ServiceError("validation_failed", 400, "ttlSeconds must be an integer number of seconds");
    }
    ttlMs = s * 1000;
    if (ttlMs < bounds.minMs || ttlMs > bounds.maxMs) {
      throw new ServiceError(
        "validation_failed", 400,
        `ttlSeconds for a ${grant} token must be between ${bounds.minMs / 1000} and ${bounds.maxMs / 1000}`,
      );
    }
  }

  const now = ctx.now();
  const mint = { createdByUserId, grant, label, ttlMs, now };
  // The first-boot mint carries no session and writes as it always has.
  if (!ctx.sessionId) return writePairingToken(asTx(ctx), mint) as Promise<PairingTokenMinted>;
  // A session's mint takes its creator's user row first ({@link lockUserRow}) and lands only while
  // that session is live, proved last ({@link holdLiveSession}): a revoke of that user either waits
  // for it and voids the code, or runs first and leaves this mint refused.
  return runInTransaction(ctx, async (txCtx) => {
    const tx = asTx(txCtx);
    if (createdByUserId !== null) await lockUserRow(tx, createdByUserId);
    const minted = await writePairingToken(tx, mint) as PairingTokenMinted;
    await holdLiveSession(tx, txCtx);
    return minted;
  }, { fence: ctx.accountId ? { accountId: ctx.accountId } : undefined });
}

/** {@link mintPairingToken}'s writes: the growth bound, then the row. A handoff's binding rides in `bound`. */
async function writePairingToken(
  tx: Tx, o: {
    createdByUserId: string | null; grant: BurnGrant; label: string; ttlMs: number; now: Date;
    bound?: { challengeHash: string; handoffFromDeviceId: string };
  },
): Promise<Omit<PairingTokenMinted, "grant"> & { grant: BurnGrant }> {
  const { createdByUserId, grant, label, ttlMs, now } = o;

  // The growth bound. A soft read (READ COMMITTED lets two concurrent mints both see cap-1),
  // which is the register capacity valve's own documented posture: the number is a rough limit
  // on an authenticated, step-up-gated surface, not a security boundary, and a serialized
  // counter row would put a write lock on every mint to enforce it exactly.
  if (createdByUserId !== null) {
    const [live] = await tx.select({ n: count() }).from(pairingTokens).where(and(
      eq(pairingTokens.createdByUserId, createdByUserId),
      isNull(pairingTokens.consumedAt),
      isNull(pairingTokens.revokedAt),
      gt(pairingTokens.expiresAt, now),
    ));
    if ((live?.n ?? 0) >= PAIRING_LIVE_TOKENS_MAX) {
      throw new ServiceError(
        "pairing_mint_limit", 409,
        `you already have ${PAIRING_LIVE_TOKENS_MAX} unredeemed pairing tokens — revoke one first`,
      );
    }
  }

  const token = generateToken();
  const expiresAt = new Date(now.getTime() + ttlMs);
  const [row] = await tx.insert(pairingTokens).values({
    createdByUserId,
    // The creator's account, and none where there is no creator (the first setup token).
    accountId: createdByUserId === null ? null : accountOfUser(createdByUserId),
    grant,
    tokenHash: hashToken(token),
    label,
    expiresAt,
    ...(o.bound ? { challengeHash: o.bound.challengeHash, handoffFromDeviceId: o.bound.handoffFromDeviceId } : {}),
  }).returning({ id: pairingTokens.id });

  return { id: row!.id, token, grant, label, expiresAt };
}

export type PairingTokenStatus = "live" | "consumed" | "revoked" | "expired";

export interface PairingTokenListed {
  id: string;
  grant: PairingGrant;
  label: string;
  createdAt: Date;
  expiresAt: Date;
  consumedAt: Date | null;
  revokedAt: Date | null;
  status: PairingTokenStatus;
}

/**
 * The caller's OWN mints, newest first — never anyone else's (account isolation is absolute on
 * a multi-user server, and this table deliberately has no account column to widen the read
 * over), and never the hash: the projection names its columns instead of selecting the row.
 * First-boot tokens (creator NULL) are listable by nobody here; their record is the boot log.
 */
export async function listPairingTokens(ctx: ServiceContext): Promise<PairingTokenListed[]> {
  const userId = requireUser(ctx);
  const now = ctx.now();
  const rows = await asTx(ctx).select({
    id: pairingTokens.id,
    grant: pairingTokens.grant,
    label: pairingTokens.label,
    createdAt: pairingTokens.createdAt,
    expiresAt: pairingTokens.expiresAt,
    consumedAt: pairingTokens.consumedAt,
    revokedAt: pairingTokens.revokedAt,
  }).from(pairingTokens)
    // The two public grants: a handoff code is no pairing a person minted, and is never listed or revoked by id.
    .where(and(eq(pairingTokens.createdByUserId, userId), inArray(pairingTokens.grant, ["invite", "device-pair"])))
    .orderBy(desc(pairingTokens.createdAt))
    // Newest hundred: the live set is capped at PAIRING_LIVE_TOKENS_MAX, so everything past
    // this bound is spent/expired history. Reaping that history is maintenance's job (the
    // `pruneExpiredInvites` path), named as a follow-up rather than half-wired here.
    .limit(100);

  return rows.map((r) => ({
    ...r,
    grant: r.grant as PairingGrant,
    // Consumed wins over revoked wins over expired: a consumed token DID something, which is
    // the fact its minter most needs to see; a revoked one was taken back deliberately.
    status: r.consumedAt !== null ? "consumed"
      : r.revokedAt !== null ? "revoked"
        : r.expiresAt.getTime() <= now.getTime() ? "expired"
          : "live",
  }));
}

/**
 * Take back one LIVE token of the caller's own. One statement, `revokeInvitesFor`'s exactly:
 * the conditions are IN the UPDATE, so it cannot revoke a token somebody is redeeming in the
 * same instant and then report success — the row lock decides. `false` means "no live token of
 * yours has this id": already consumed, already revoked, expired, somebody else's, or unknown —
 * all one answer, because the caller's own `GET /pair` already tells them which.
 */
export async function revokePairingToken(ctx: ServiceContext, id: string): Promise<boolean> {
  const userId = requireUser(ctx);
  const now = ctx.now();
  // The exact uuid shape, checked BEFORE the query: `id` arrives from the URL, and a value the
  // uuid column cannot cast (Postgres 22P02) would surface as a 500 where the answer is the
  // same "no live token of yours" every other miss gets.
  if (typeof id !== "string"
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return false;
  const rows = await asTx(ctx).update(pairingTokens)
    .set({ revokedAt: now })
    .where(and(
      eq(pairingTokens.id, id),
      eq(pairingTokens.createdByUserId, userId),
      isNull(pairingTokens.consumedAt),
      isNull(pairingTokens.revokedAt),
      gt(pairingTokens.expiresAt, now),
    ))
    .returning({ id: pairingTokens.id });
  return rows.length === 1;
}

export interface PairingConsumed {
  id: string;
  grant: PairingGrant;
  label: string;
  createdByUserId: string | null;
}

/** A spent handoff code: its row, and the device of the session that minted it. */
export interface HandoffConsumed extends Omit<PairingConsumed, "grant"> {
  grant: typeof APP_HANDOFF_GRANT;
  handoffFromDeviceId: string | null;
}

/**
 * The atomic burn — the single statement the module header froze. `null` means "no live token
 * of this grant matches", with every cause deliberately indistinguishable. Exported for the
 * redeem flows below and for the race test; API callers go through those flows.
 *
 * For `device-pair` the WHERE also requires a creator (`created_by_user_id IS NOT NULL`):
 * {@link mintPairingToken} refuses to create the ownerless kind, but a row planted by hand must
 * refuse WITHOUT being burned rather than consume and then fail to mint a session for nobody.
 */
export async function consumePairingToken(
  ctx: ServiceContext, input: { token: string; grant: PairingGrant },
): Promise<PairingConsumed | null>;
export async function consumePairingToken(
  ctx: ServiceContext, input: { token: string; grant: typeof APP_HANDOFF_GRANT; verifier: string },
): Promise<HandoffConsumed | null>;
export async function consumePairingToken(
  ctx: ServiceContext, input: { token: string; grant: BurnGrant; verifier?: string },
): Promise<PairingConsumed | HandoffConsumed | null> {
  const raw = typeof input.token === "string" ? input.token.trim() : "";
  // Bounded before it reaches sha256, `claimDesktopLink`'s reason: this value arrives from an
  // anonymous caller and an unbounded body is free work. A real token is 43 characters.
  if (raw.length === 0 || raw.length > 512) return null;
  const handoff = input.grant === APP_HANDOFF_GRANT;
  if (!handoff && !GRANTS.has(input.grant)) return null;
  if (handoff && !isVerifier(input.verifier)) return null;
  const now = ctx.now();

  const conditions = liveTokenConditions(raw, input.grant, now, handoff ? hashToken(input.verifier!) : undefined);
  const [row] = await asTx(ctx).update(pairingTokens)
    .set({ consumedAt: now })
    .where(and(...conditions))
    .returning({
      id: pairingTokens.id,
      grant: pairingTokens.grant,
      label: pairingTokens.label,
      createdByUserId: pairingTokens.createdByUserId,
      // Asked of a handoff's burn alone: the two public grants' statement stays as it was.
      ...(handoff ? { handoffFromDeviceId: pairingTokens.handoffFromDeviceId } : {}),
    });
  if (!row) return null;
  return handoff
    ? { ...row, grant: APP_HANDOFF_GRANT, handoffFromDeviceId: (row as { handoffFromDeviceId?: string | null }).handoffFromDeviceId ?? null }
    : { ...row, grant: row.grant as PairingGrant };
}

/**
 * The burn's conjuncts, one list: the redeem's account read asks exactly what the burn will. A handoff's burn also
 * asks for its challenge, the hash of the verifier presented: a wrong verifier matches no row and burns nothing.
 */
function liveTokenConditions(raw: string, grant: BurnGrant, now: Date, challengeHash?: string): SQL[] {
  const conditions: SQL[] = [
    eq(pairingTokens.tokenHash, hashToken(raw)),
    eq(pairingTokens.grant, grant),
    isNull(pairingTokens.consumedAt),
    isNull(pairingTokens.revokedAt),
    gt(pairingTokens.expiresAt, now),
  ];
  if (grant === "device-pair") conditions.push(isNotNull(pairingTokens.createdByUserId));
  if (grant === APP_HANDOFF_GRANT) {
    conditions.push(isNotNull(pairingTokens.createdByUserId), eq(pairingTokens.challengeHash, challengeHash ?? ""));
  }
  return conditions;
}

/** An SHA-256 verifier as RFC 7636 shapes it: 43 to 128 unreserved characters. */
function isVerifier(v: unknown): v is string {
  return typeof v === "string" && /^[A-Za-z0-9._~-]{43,128}$/.test(v);
}

/** What a pairing link's hash reads as, without spending it. `unknown` for every miss. */
export type PairLinkState = "live" | "spent" | "expired" | "revoked" | "unknown";

/** The shape `hashToken` writes: sha256, base64url, no padding. Anything else is refused. */
const TOKEN_HASH_SHAPE = /^[A-Za-z0-9_-]{43}$/;

/**
 * THE STATE OF A LINK, READ BY ITS HASH — one SELECT, no write. A client checking a link before
 * it configures anything sends `sha256(token)`, which cannot be redeemed, so the redeem stays the
 * only spender. The same conjuncts as the burn's grant and creator, so a row the redeem would
 * refuse whatever its state reads `unknown`. Consumed wins over revoked wins over expired.
 */
export async function pairingLinkState(
  ctx: ServiceContext, tokenHash: unknown, grant: PairingGrant = "device-pair",
): Promise<PairLinkState> {
  if (typeof tokenHash !== "string" || !TOKEN_HASH_SHAPE.test(tokenHash)) {
    throw new ServiceError("validation_failed", 400, "tokenHash must be the link's sha256, base64url");
  }
  const [row] = await bridgeTx(keyedCredentialDb(ctx, tokenHash)).select({
    expiresAt: pairingTokens.expiresAt,
    consumedAt: pairingTokens.consumedAt,
    revokedAt: pairingTokens.revokedAt,
  }).from(pairingTokens)
    .where(and(
      eq(pairingTokens.tokenHash, tokenHash),
      eq(pairingTokens.grant, grant),
      grant === "device-pair" ? isNotNull(pairingTokens.createdByUserId) : undefined,
    ))
    .limit(1);
  if (!row) return "unknown";
  if (row.consumedAt !== null) return "spent";
  if (row.revokedAt !== null) return "revoked";
  return row.expiresAt.getTime() <= ctx.now().getTime() ? "expired" : "live";
}

/**
 * The one thing the device-pair redeem needs from the auth service, as a port: the session
 * mint. `AuthService.establishPairedDevice` is the implementation — the same `establish`
 * machinery behind `claimDesktopLink`, never hand-rolled here — and taking it as a parameter
 * keeps this module free of the auth service's construction graph.
 */
export interface PairedDeviceSessionMinter {
  establishPairedDevice(
    ctx: ServiceContext, b: { userId: string; label: string; kind: PairedDeviceKind; handedOffFrom?: string | null; calendarOnly?: boolean },
  ): Promise<{ tokens: OAuthTokens }>;
}

/**
 * Redeem a `device-pair` token: consume it and mint a device-labelled session + refresh family
 * for the token's CREATOR — pairing signs a new device into the minter's own account (the mint
 * demanded session + step-up). One transaction: a mint failure un-burns the token. The response
 * is the bearer pair only, `claimDesktopLink`'s shape — a Set-Cookie would turn a token shown on
 * a screen into a browser session. `kind` is the redeemer's self-declaration, for the DEVICE ROW
 * only: ABSENT means `"web"`; a value outside the closed set refuses `validation_failed` BEFORE
 * the burn, so a malformed declaration does not cost the single-use token. It never reaches the
 * session's LIFETIME — anonymous wire input; `establishPairedDevice` pins the bearer surface.
 */
export async function redeemDevicePair(
  ctx: ServiceContext, auth: PairedDeviceSessionMinter, input: { token: string; kind?: PairedDeviceKind; calendarOnly?: boolean },
): Promise<{ tokens: OAuthTokens }> {
  const kind = input.kind === undefined ? "web" : input.kind;
  // The same closed set `establishPairedDevice` enforces (it re-checks; this refusal is the
  // one that matters because it happens BEFORE the burn — see the header). Platform-qualified
  // kinds (desktop-linux, mobile-android, …) joined the vocabulary so the device list and the
  // staleness alarm can say WHICH install a row is; `"macos"` stays as the legacy spelling.
  if (!PAIRED_DEVICE_KINDS.has(kind)) {
    throw new ServiceError("validation_failed", 400,
      `device kind must be one of ${[...PAIRED_DEVICE_KINDS].map((k) => `"${k}"`).join(", ")}`);
  }
  // THE CREATOR'S ACCOUNT, read before the burn so the fence can be the transaction's first
  // statement: one plain read with the burn's own conjuncts. A miss is the burn's answer, given
  // before anything is spent; the burn then has to name the same creator.
  const raw = typeof input.token === "string" ? input.token.trim() : "";
  if (raw.length === 0 || raw.length > 512) throw pairingInvalid();
  const [row] = await bridgeTx(keyedCredentialDb(ctx, hashToken(raw)))
    .select({ userId: pairingTokens.createdByUserId, accountId: pairingTokens.accountId })
    .from(pairingTokens).where(and(...liveTokenConditions(raw, "device-pair", ctx.now()))).limit(1);
  if (!row?.accountId || !row.userId) throw pairingInvalid();
  const { accountId, userId } = row;
  refuseCrossAccountCredential(ctx, accountId);
  const owner = credentialContext(ctx, accountId);
  const paired = await runInTransaction(owner, async (txCtx) => {
    const consumed = await consumePairingToken(txCtx, { token: input.token, grant: "device-pair" });
    if (!consumed || consumed.createdByUserId !== userId) throw pairingInvalid();
    return auth.establishPairedDevice(txCtx, {
      userId: consumed.createdByUserId,
      label: consumed.label.length > 0 ? consumed.label : "Paired device",
      kind,
      calendarOnly: input.calendarOnly,
    });
  }, { fence: { accountId } });
  // The device is made and committed: the account's other clients are told (`device-doorbell.ts`).
  await ringDeviceMade(owner, accountId);
  return paired;
}

/** Where a handoff's mint is written down: `SessionLifecycle` implements it over its audit trail. */
export interface AppHandoffAuditor {
  noteAppHandoffIssued(ctx: ServiceContext, o: { userId: string; deviceId: string; target: AppHandoffTarget }): Promise<void>;
}

/** The refusals of a handoff's mint, each a `ServiceError` code the route answers beside the rotated pair. */
function handoffRefused(): ServiceError {
  return new ServiceError("handoff_refused", 403, "this session cannot hand its sign-in to another app");
}

/** A label's own words for the app it came from, taken off before the target's word is put on. */
const APP_PREFIX = /^(?:ohmail|ohcal) · /;

/**
 * MINT A HANDOFF: the code one phone app hands its sibling on the same phone, so the sibling signs in with a device
 * session of its own. `renewed` is the refresh token the native rotation has JUST answered (`POST /pair/handoff`
 * rotates first): an access token alone mints nothing, and a thief's mint is seen at the rightful phone's next
 * renewal as a thief's renewal is. Bound to the receiver's SHA-256 `challenge` (never minted unbound) and to the
 * device of this session; 60 seconds, single use, {@link APP_HANDOFF_PER_HOUR} an hour per person, at most
 * {@link APP_HANDOFF_LIVE_MAX} handed-off sessions live. The session must be full and a named phone's.
 */
export async function mintAppHandoff(
  ctx: ServiceContext, auditor: AppHandoffAuditor,
  input: { renewed: string; challenge: string; target: AppHandoffTarget },
): Promise<{ token: string; expiresIn: number }> {
  if (typeof input.challenge !== "string" || !TOKEN_HASH_SHAPE.test(input.challenge)) {
    throw new ServiceError("validation_failed", 400, "challenge must be a SHA-256 challenge, base64url");
  }
  if (typeof input.target !== "string" || !TARGETS.has(input.target)) {
    throw new ServiceError("validation_failed", 400, 'target must be "ohmail" or "ohcal"');
  }
  const now = ctx.now();
  const digest = hashToken(String(input.renewed ?? ""));
  const [held] = await bridgeTx(keyedCredentialDb(ctx, digest)).select({
    sessionId: refreshTokens.sessionId, userId: refreshTokens.userId, accountId: refreshTokens.accountId,
  }).from(refreshTokens).where(and(
    eq(refreshTokens.tokenHash, digest),
    isNull(refreshTokens.revokedAt),
    isNull(refreshTokens.consumedAt),
    gt(refreshTokens.expiresAt, now),
  )).limit(1);
  if (!held) throw handoffRefused();
  refuseCrossAccountCredential(ctx, held.accountId);
  return runInTransaction(credentialContext(ctx, held.accountId), async (txCtx) => {
    const tx = asTx(txCtx);
    await lockUserRow(tx, held.userId);
    const [session] = await dialect(tx).forUpdate(tx.select({
      deviceId: sessions.deviceId, scope: sessions.scope,
    }).from(sessions).where(and(eq(sessions.id, held.sessionId), isNull(sessions.revokedAt))).limit(1), { mode: "share" });
    if (!session || session.scope !== "full" || session.deviceId === null) throw handoffRefused();
    const [device] = await tx.select({ kind: devices.kind, label: devices.label })
      .from(devices).where(and(eq(devices.id, session.deviceId), eq(devices.userId, held.userId))).limit(1);
    if (!device || !MOBILE_KINDS.has(device.kind)) throw handoffRefused();
    // Minted within the hour, read by the expiry this service stamped (never the store's own clock).
    const [minted] = await tx.select({ n: count() }).from(pairingTokens).where(and(
      eq(pairingTokens.createdByUserId, held.userId),
      eq(pairingTokens.grant, APP_HANDOFF_GRANT),
      gt(pairingTokens.expiresAt, new Date(now.getTime() - HOUR_MS + APP_HANDOFF_TTL_MS)),
    ));
    if ((minted?.n ?? 0) >= APP_HANDOFF_PER_HOUR) {
      throw new ServiceError("handoff_rate_limited", 429, "too many handoffs this hour", undefined, true);
    }
    const [children] = await tx.select({ n: count() }).from(sessions)
      .innerJoin(devices, eq(devices.id, sessions.deviceId))
      .where(and(eq(sessions.userId, held.userId), isNull(sessions.revokedAt), isNotNull(devices.handedOffFrom)));
    if ((children?.n ?? 0) >= APP_HANDOFF_LIVE_MAX) {
      throw new ServiceError("handoff_limit", 409, "too many apps signed in by a handoff: take one back in Devices");
    }
    const label = `${input.target} · ${device.label.replace(APP_PREFIX, "")}`.slice(0, PAIRING_LABEL_MAX);
    const written = await writePairingToken(tx, {
      createdByUserId: held.userId, grant: APP_HANDOFF_GRANT, label, ttlMs: APP_HANDOFF_TTL_MS, now,
      bound: { challengeHash: input.challenge, handoffFromDeviceId: session.deviceId },
    });
    await auditor.noteAppHandoffIssued(txCtx, { userId: held.userId, deviceId: session.deviceId, target: input.target });
    return { token: written.token, expiresIn: APP_HANDOFF_TTL_MS / 1000 };
  }, { fence: { accountId: held.accountId } });
}

/**
 * REDEEM A HANDOFF: {@link redeemDevicePair}'s shape for the third grant. The kind is a phone's, checked before the
 * burn; the verifier is checked for shape before any query, and the burn asks for its hash as the challenge, so a
 * wrong one matches nothing and burns nothing. After the burn, inside the same transaction, a live session of the
 * minting device must still exist (a code is spent only while the session that minted it lives). The new session is
 * scoped to the intended app, with no step-up time; its device records whose child it is.
 */
export async function redeemAppHandoff(
  ctx: ServiceContext, auth: PairedDeviceSessionMinter, input: { token: string; verifier: string; kind: PairedDeviceKind },
): Promise<{ tokens: OAuthTokens; calendarOnly: boolean }> {
  if (typeof input.kind !== "string" || !MOBILE_KINDS.has(input.kind)) {
    throw new ServiceError("validation_failed", 400, 'device kind must be "mobile-android" or "mobile-ios"');
  }
  const raw = typeof input.token === "string" ? input.token.trim() : "";
  if (raw.length === 0 || raw.length > 512 || !isVerifier(input.verifier)) throw pairingInvalid();
  const [row] = await bridgeTx(keyedCredentialDb(ctx, hashToken(raw)))
    .select({ userId: pairingTokens.createdByUserId, accountId: pairingTokens.accountId })
    .from(pairingTokens).where(and(...liveTokenConditions(raw, APP_HANDOFF_GRANT, ctx.now(), hashToken(input.verifier)))).limit(1);
  if (!row?.accountId || !row.userId) throw pairingInvalid();
  const { accountId, userId } = row;
  refuseCrossAccountCredential(ctx, accountId);
  const owner = credentialContext(ctx, accountId);
  const handed = await runInTransaction(owner, async (txCtx) => {
    const consumed = await consumePairingToken(txCtx, { token: input.token, grant: APP_HANDOFF_GRANT, verifier: input.verifier });
    if (!consumed || consumed.createdByUserId !== userId || consumed.handoffFromDeviceId === null) throw pairingInvalid();
    const tx = asTx(txCtx);
    const [parent] = await dialect(tx).forUpdate(tx.select({ id: sessions.id }).from(sessions).where(and(
      eq(sessions.deviceId, consumed.handoffFromDeviceId),
      eq(sessions.userId, userId),
      isNull(sessions.revokedAt),
    )).orderBy(asc(sessions.id)).limit(1), { mode: "share" });
    if (!parent) throw pairingInvalid();
    // The label prefix is stamped by the handoff minter from its validated target.
    const calendarOnly = consumed.label.startsWith("ohcal · ");
    const { tokens } = await auth.establishPairedDevice(txCtx, {
      userId,
      label: consumed.label,
      kind: input.kind,
      handedOffFrom: consumed.handoffFromDeviceId,
      calendarOnly,
    });
    return { tokens, calendarOnly };
  }, { fence: { accountId } });
  // A handed-off app is a device of its own in Devices: made and committed, and told as a pairing is.
  await ringDeviceMade(owner, accountId);
  return handed;
}

function requireUser(ctx: ServiceContext): string {
  if (!ctx.userId) throw new ServiceError("unauthorized", 401, "authentication required");
  return ctx.userId;
}
