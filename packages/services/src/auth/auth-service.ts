import { randomInt, randomUUID, timingSafeEqual } from "node:crypto";
// `lt` is imported UNDER AN ALIAS: `lt` is the local name every 2FA verify uses for its
// login-token row, and the shadowing turns a comparison into "call an object".
import { and, asc, count, desc, eq, gt, inArray, isNotNull, isNull, like, lt as lessThan, lte, or, sql, type SQL } from "drizzle-orm";
import {
  accounts, accountSettings, users, devices, refreshTokens, sessions, readAccountErasedAt, fencedAccountOf, inTransactionHandle,
  AccountErasedError, fencedAccountWrite,
  markFenced, accountOfUser, assertBinding, bindDb, onServerPool, rebindTx, isCredentialKey, BINDING_KEY_MAX, type LedgerTx, type Tx,
} from "@trafficflow/db";
import { dialect } from "@trafficflow/db/dialect";
import { recordSettingsChange, SUPPORTED_LOCALES } from "../consent-seed.js";
import { createLogger } from "@trafficflow/core/mail";
import {
  credentials,
  webauthnCredentials,
  webauthnChallenges,
  totpSecrets,
  recoveryCodes,
  loginTokens,
  oauthAuthCodes,
  authEvents,
  authThrottle,
  invites,
  mailboxOauthDeviceCeremonies,
  waitlist,
  pushSubscriptions,
  pruneWebauthnChallenges,
  erasedBearerAccount,
  KNOWN_CLIENT_RETENTION_MS,
  AUTH_EVENTS_RETENTION_MS,
} from "@trafficflow/db/cloud";
import {
  assertPassWalk, bridgeDb, bridgeTx, credentialContext, dbFor, keyedCredentialDb, registrationContext,
  type Db, type PassRoster, type ServiceContext, type UnboundDb,
} from "../context.js";
import { OAuthCodeReplayed, ServiceError } from "../errors.js";
import { pruneWakeRows } from "../push-service.js";
import { consumeInvite, inviteError, normalizeInviteCode } from "../invites.js";
import { reserveIpSlot } from "../ip-throttle.js";
import { addressUnitOf, ipClassOf, networkVerdict, type NetworkVerdict } from "./ip-class.js";
import { credentialRefused } from "./credential-refused.js";
import { clampPageLimit } from "../pagination.js";
// The ONE definition of "a valid address" — see {@link requireEmail} for why registration
// borrows the mailer's predicate instead of growing a second one.
import { normalizeRecipient } from "../mail/port.js";
// The token `purpose` the mail service mints verification links under. Imported rather than
// re-spelled: a second literal here that drifted from the mail service's would make `verifyEmail`
// peek at rows `consumeEmailVerification` cannot consume, i.e. a link that validates and never
// works.
import { EMAIL_VERIFY_PURPOSE, PASSWORD_RESET_PURPOSE } from "../mail/mail-service.js";
import { mailLocaleOf } from "../mail/templates.js";
import { generateToken, hashToken, sha256, type PasswordHasher } from "./crypto.js";
import { throttleKeysFor, THROTTLE_PREFIX, type ThrottleKeys } from "./throttle-keys.js";
import type { AuthDeps, AuthConfig } from "./types.js";
import type {
  SessionUser, TwofaEnrolled, PasskeyDTO, LoginResult, SessionEstablished, OAuthTokens,
  RecoveryCodesResp, AuthAuditEvent, DeviceKind, ReuseSweep,
  EnrollmentSessionEstablished, RegistrationResult, VerifyEmailResult,
} from "./types.js";
import { isUuid } from "../ids.js";
import { sessionScopeOf, type SessionScope } from "./resolve-session.js";
import {
  buildRegistrationOptions, verifyRegistration,
  buildAuthenticationOptions, verifyAssertion,
  type StoredWebauthnCredential,
} from "./webauthn.js";
import {
  allowedOrigins, assertOriginConfig, resolveCeremonyOrigin, tryNormalizeOrigin,
} from "./origins.js";
import { newTotpSecret, totpUri, verifyTotp } from "./totp.js";
import {
  PAIRED_DEVICE_KINDS, SessionLifecycle, holdLiveSession, installClassOf, lockUserRow, mintsNamedDevice, refuseCrossAccountCredential,
  type InstallClass, type SignInMade,
} from "./session-lifecycle.js";
import { browserOf } from "./browser-name.js";
import { ringDeviceMade } from "./device-doorbell.js";

type NoticeRecipient = { accountId: string; id: string };

/** Where a swallowed auth fault is named: `err` is class and code, never its message. */
const authLog = createLogger({ service: "auth" });

/** How far back a full session is told of the account's reuse sweeps, in days. */
const REUSE_SWEEP_WINDOW_DAYS = 14;
/** The most sweeps one session read lists, and one acknowledgement names. */
export const REUSE_SWEEPS_MAX = 20;
/** Sweep rows read per listing, acknowledged ones included, before the newest open ones are kept. */
const REUSE_SWEEPS_SCAN = 100;
/** Ended session families, and matched mailbox grants, one sign-out prune statement takes. */
const GRANT_PRUNE_BATCH = 500;
/** An acknowledgement row's `device`: this prefix and the sweep row's id. */
const REUSE_ACK_PREFIX = "ack=";
/** The swept session's id in the sweep row's `device` (`family=… session=… depth=…`). */
const SWEPT_SESSION = /(?:^| )session=([0-9a-f-]{36})(?= |$)/;

type Method = "webauthn" | "totp" | "recovery_code";
const asTx = (ctx: ServiceContext): Tx => bridgeTx(ctx.db);

/**
 * The platform-qualified desktop kinds — what a CURRENT desktop declares on the two seams where
 * it identifies itself: the link-claim and the password sign-in's TOTP verify. Narrower than the
 * device vocabulary on purpose: `"web"` is excluded (the staleness alarm excludes kind `web`, so
 * declaring it would be an attribution dodge); the mobile kinds are excluded (a phone arrives
 * through the pairing redeem, so the declaration cannot be true); `"macos"` is excluded HERE and
 * admitted separately in {@link DESKTOP_CLAIM_KINDS} — on the verify seam it is the one kind
 * whose derived lifetime surface is `native`, and anonymous wire input must not choose the long
 * window.
 */
const DESKTOP_DECLARED_KINDS: ReadonlySet<string> = new Set<DeviceKind>([
  "desktop-linux", "desktop-macos", "desktop-windows",
]);

/**
 * What `POST /auth/desktop-claim` may say it is: the declared desktop kinds plus the legacy
 * `"macos"` spelling — which is also the DEFAULT when the field is absent, because every
 * shipped desktop build claims without the field and its device rows have always said `macos`.
 * Admitting `macos` explicitly here is safe where it is not on the verify seam: the claim's
 * mint pins `surface: "native"` for every admissible kind (the transport truth — it answers a
 * bearer pair), so the declaration selects a row label and nothing about the credential.
 */
const DESKTOP_CLAIM_KINDS: ReadonlySet<string> = new Set<DeviceKind>([
  "macos", "desktop-linux", "desktop-macos", "desktop-windows",
]);

/** The one refusal sentence for a kind outside its seam's closed set. */
function invalidDeviceKind(admissible: ReadonlySet<string>): ServiceError {
  return new ServiceError("validation_failed", 400,
    `device kind must be one of ${[...admissible].map((k) => `"${k}"`).join(", ")}`);
}

/** The longest name a passkey keeps, in characters. */
const PASSKEY_LABEL_MAX = 60;

/**
 * A passkey's name as it is kept: one line, cut at whole characters. A line break is a space; a sign that only steers
 * the text (direction, zero width) goes without one, but the two joiners stay: Persian words and joined emoji need
 * them. What then holds nothing to see is no name.
 */
function passkeyLabel(v: unknown): string {
  if (typeof v !== "string") return "";
  const line = v.slice(0, 1_000)
    .replace(/[\p{Cc}\u2028\u2029]+/gu, " ").replace(/(?![\u200c\u200d])\p{Cf}/gu, "")
    .replace(/\s+/g, " ").trim();
  return /[\p{L}\p{N}\p{P}\p{S}]/u.test(line) ? [...line].slice(0, PASSKEY_LABEL_MAX).join("").trimEnd() : "";
}

/** A passkey's id from a path. One that has no id's shape names nothing. */
function requirePasskeyId(v: unknown): string {
  if (!isUuid(v)) throw new ServiceError("not_found", 404, "passkey not found");
  return v as string;
}

/**
 * Require a non-blank string body field. The UNAUTHENTICATED auth routes are the
 * only surface reachable with no credential at all, and every one of them used to
 * destructure straight into `.trim()` / `hashToken()`: a `{}` body reached
 * `withErrorEnvelope`'s non-ServiceError branch and answered **500**. A malformed
 * request is a 400, and it must be one before any DB or crypto work happens.
 */
function requireField(v: unknown, field: string): string {
  if (typeof v !== "string" || v.trim() === "") {
    throw new ServiceError("validation_failed", 400, `${field} is required`);
  }
  return v;
}

/**
 * The challenge a submitted WebAuthn assertion was actually signed over, read from its own
 * `clientDataJSON` — the base64url value the browser wrote there verbatim from the options.
 * A SELECTOR for the challenge-row claim, never a proof: `verifyAssertion` still checks the
 * signature over the claimed row's challenge and origin, so lying here can only select a row
 * the signature then fails against. `null` for anything malformed — the caller treats that as
 * a failed factor, exactly as a garbled signature would land.
 */
function challengeOfAssertion(credential: unknown): string | null {
  try {
    const cdj = (credential as { response?: { clientDataJSON?: unknown } })?.response?.clientDataJSON;
    if (typeof cdj !== "string" || cdj.length === 0) return null;
    const parsed = JSON.parse(Buffer.from(cdj, "base64url").toString("utf8")) as { challenge?: unknown };
    return typeof parsed.challenge === "string" && parsed.challenge.length > 0 ? parsed.challenge : null;
  } catch {
    return null;
  }
}

/**
 * The advertised password rule, enforced where it is true — on the server. `/join` renders
 * `minLength={12}`, and that HTML attribute used to be the entire enforcement: a direct API
 * caller could register with `x`. It matters because between `register` and the first factor the
 * password is the ONLY credential, and `login` on a zero-factor user re-mints an enrollment
 * session — a guessable password lets an attacker enroll THEIR passkey. The MAXIMUM is not
 * tidiness: scrypt is ~100 ms on a public route, so without a ceiling a caller spends the host's
 * CPU at will; 256 is past any real passphrase. Length is counted in CODE POINTS: a 12-emoji
 * passphrase is twelve characters to the person who typed it.
 */
export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 256;

/**
 * The longest `state` `GET /oauth/authorize` will echo into its redirect.
 *
 * RFC 6749 sets no maximum — `state` is opaque to us, and that is the point of it — so this is a
 * practical ceiling rather than a derived one: 2 048 characters is what a whole URL has been
 * expected to fit in for two decades, and the value is going into a `Location` header. Unbounded
 * it was a caller-chosen header value, which the proxy in front answers with a 431 or a 502 for
 * what is plainly a bad request.
 */
export const OAUTH_STATE_MAX_CHARS = 2048;

/**
 * The FOURTH `login_tokens` purpose — an open, unconfirmed native authorization.
 *
 * Mutually invisible by query, exactly as `desktop_link` and `email_verify` are: every reader of
 * that table names its purpose, so a row written here can never be presented as a first factor, a
 * mailed verification or a handoff code. The column it fills, `oauth_meta`, was created for this
 * flow and had never been written by anything.
 */
export const OAUTH_AUTHORIZE_PURPOSE = "oauth_authorize";

/**
 * ONE sentence for every way an authorization request can fail to be one: unknown, expired,
 * already confirmed, or belonging to another session. They are the same answer on purpose — told
 * apart, the refusal says whether a given handle was ever real.
 */
const invalidAuthorizeRequest = (): ServiceError =>
  new ServiceError("invalid_grant", 400, "that authorization request is no longer open");

/** The authorization request as it is stored — the whole of what a confirmation may mint from. */
interface AuthorizeRequestMeta {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  scope: string;
  state: string;
  sessionId: string | null;
  /** ISO, because `jsonb` has no `Date`; re-hydrated at the one point it is written to a row. */
  twofaAt: string | null;
}

/**
 * Read the stored request back, or answer `null`. Every field is checked for its TYPE rather than
 * cast: this is a `jsonb` column, so what comes back is whatever was written — and a shape that
 * drifted must fail the ceremony rather than reach `insert` as `undefined` and mint a code bound
 * to nothing.
 */
function readAuthorizeMeta(raw: unknown): AuthorizeRequestMeta | null {
  if (typeof raw !== "object" || raw === null) return null;
  const m = raw as Record<string, unknown>;
  const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
  const clientId = str(m.clientId);
  const redirectUri = str(m.redirectUri);
  const codeChallenge = str(m.codeChallenge);
  const scope = str(m.scope);
  const state = str(m.state);
  if (clientId === null || redirectUri === null || codeChallenge === null || scope === null || state === null) {
    return null;
  }
  return {
    clientId, redirectUri, codeChallenge, scope, state,
    sessionId: str(m.sessionId),
    twofaAt: str(m.twofaAt),
  };
}

/**
 * What a desktop link row, or a confirmed desktop approval row, carries: the session that minted or
 * confirmed it, and that session's factor time.
 */
interface DesktopGrantMeta {
  sessionId: string | null;
  /** ISO, for `AuthorizeRequestMeta.twofaAt`'s reason. */
  twofaAt: string | null;
}

/**
 * Read a desktop link's or approval's meta back, or answer `null`. A row written before the factor
 * time was carried has none, and a value that is not a time reads as absent: the claim then stamps NULL.
 */
function readDesktopGrantMeta(raw: unknown): DesktopGrantMeta | null {
  if (typeof raw !== "object" || raw === null) return null;
  const m = raw as Record<string, unknown>;
  const at = typeof m.twofaAt === "string" && !Number.isNaN(Date.parse(m.twofaAt)) ? m.twofaAt : null;
  return { sessionId: typeof m.sessionId === "string" ? m.sessionId : null, twofaAt: at };
}

/**
 * A pending approval's meta is `{networkKey}` until the confirm replaces it with the grant's: the
 * key when it is one (32 hex), else `""`, which never reads `same`.
 */
function pendingNetworkKey(raw: unknown): string {
  if (typeof raw !== "object" || raw === null) return "";
  const key = (raw as Record<string, unknown>).networkKey;
  return typeof key === "string" && /^[0-9a-f]{32}$/.test(key) ? key : "";
}

/** A closed set of phone schemes or a loopback port and random path. Never accept a URL. */
function proofDestination(value: unknown, phone: boolean): value is string {
  if (typeof value !== "string") return false;
  if (phone) return /^(ohmail|ohcal)(-preview)?$/.test(value);
  if (value === "manual") return true;
  const match = /^([1-9]\d{3,4})\/[a-f0-9]{32}$/.exec(value);
  return !!match && Number(match[1]) >= 1024 && Number(match[1]) <= 65535;
}

function pendingReturn(raw: unknown): string | undefined {
  return raw && typeof raw === "object" && "proofReturn" in raw && typeof raw.proofReturn === "string"
    ? raw.proofReturn : undefined;
}

function approvalCodeHash(raw: unknown): string | null {
  return typeof raw === "object" && raw && "codeHash" in raw && typeof raw.codeHash === "string" ? raw.codeHash : null;
}

function bindingCodeHash(raw: unknown): string | null {
  return typeof raw === "object" && raw && "bindingHash" in raw && typeof raw.bindingHash === "string"
    ? raw.bindingHash : approvalCodeHash(raw);
}

/** Only the issuing server marks older Cloud requests. Missing proof alone never opts out. */
function legacyApproval(raw: unknown): boolean {
  return typeof raw === "object" && raw !== null && "legacyApproval" in raw && raw.legacyApproval === true
    && !("codeHash" in raw) && !("bindingHash" in raw);
}

function calendarApproval(raw: unknown): boolean {
  return typeof raw === "object" && raw !== null && "scope" in raw && raw.scope === "calendar";
}

/**
 * The meta a desktop grant is written with: the asking session and its factor time, read plainly
 * (the mint proves the session live last). Self-hosted claims inherit that time, so a desktop signed in from
 * this session ages out of step-up on this session's factor, never on the claim's clock.
 */
async function desktopGrantMeta(db: Tx, ctx: ServiceContext): Promise<DesktopGrantMeta> {
  const [asking] = ctx.sessionId
    ? await db.select({ lastTwofaAt: sessions.lastTwofaAt }).from(sessions)
      .where(eq(sessions.id, ctx.sessionId)).limit(1)
    : [];
  return { sessionId: ctx.sessionId ?? null, twofaAt: asking?.lastTwofaAt ? asking.lastTwofaAt.toISOString() : null };
}

/**
 * An address, said enough to be recognised and not enough to be read out.
 *
 * The confirmation page's job is to answer "which account is this?" for somebody who is looking
 * at their own screen — and that screen can be shared, projected or photographed, so the local
 * part is reduced to its first character. The domain survives: an account is told apart from
 * another by its domain far more often than by its first letter. An address with no local part
 * to shorten is returned as it is rather than as a mask of nothing.
 */
export function maskAddress(address: string): string {
  const at = address.lastIndexOf("@");
  if (at <= 0) return address;
  const local = address.slice(0, at);
  const domain = address.slice(at);
  if (local.length <= 1) return `${local}${"•".repeat(2)}${domain}`;
  return `${local[0]}${"•".repeat(Math.min(local.length - 1, 3))}${domain}`;
}

function requirePassword(v: unknown): string {
  const password = requireField(v, "password");
  const length = [...password].length;
  if (length < PASSWORD_MIN_LENGTH || length > PASSWORD_MAX_LENGTH) {
    throw new ServiceError(
      "validation_failed", 400,
      `password must be between ${PASSWORD_MIN_LENGTH} and ${PASSWORD_MAX_LENGTH} characters`,
    );
  }
  return password;
}

/**
 * The same gap `requirePassword` closed, in the field next to it. `register` normalized the
 * address and never checked its SHAPE, so `{"email":"not-an-email"}` created a real account — hit
 * in the wild immediately after public signup opened. Invite-only signup had bounded this by
 * accident: `consumeInvite` was an email validator nobody had written, and a check that is only a
 * side effect of another check disappears silently when that one moves. The address IS the
 * account: login identity, only recovery path, receipt target. It DELEGATES to
 * `normalizeRecipient` — one predicate cannot drift against itself. `login` deliberately does NOT
 * call this: an account predating the rule must still sign in.
 */
function requireEmail(v: unknown): string {
  const email = normalizeRecipient(requireField(v, "email"));
  if (!email) throw new ServiceError("validation_failed", 400, "email must be a valid address");
  return email;
}

/**
 * The one sentence a taken address gets, from both the read and the constraint.
 *
 * It takes the invite question as an argument, because the trailing reassurance
 * ("your invite is untouched") is a statement about an invite, and a public signup does not
 * have one. Telling somebody who never held a code that theirs is safe is a small lie, and
 * small lies in refusal copy are how a user concludes the product does not know what
 * happened to them.
 */
const emailTaken = (hadInvite: boolean): ServiceError => new ServiceError(
  "email_taken", 409,
  "There is already an ohmail account for this address. Sign in instead" +
  (hadInvite ? " — your invite is untouched if you need it later." : "."),
);

/**
 * The per-IP signup limit refused, as a slot claim rather than a lockout.
 *
 * 429, not the 423 `account_locked` this endpoint used to answer: there is no account (the
 * request is to create one) and nothing failed. See `ip-throttle.ts` for the full argument
 * and for why the counter itself is unchanged.
 */
const registrationRateLimited = (): ServiceError => new ServiceError(
  "rate_limited", 429,
  "Too many signups from this connection. Give it a few minutes and try again.",
);

/**
 * The lockout refusal — ONE spelling, used by every throttle arm.
 *
 * The status, the code and the sentence are identical wherever the lockout speaks, because a
 * difference between two of those arms is an account-existence oracle: the unknown-email branch
 * of `login` once answered 401 for ever while a registered one answered 423, which is an
 * unlimited and perfectly reliable enumeration signal.
 */
const lockedOut = (until: Date): ServiceError => new ServiceError(
  "account_locked", 423, "too many failed attempts",
  { retryAfter: Math.max(1, Math.ceil((until.getTime() - Date.now()) / 1000)) },
);

/**
 * The per-address ceiling's refusal: 429, never 423, and a sentence — the account holder's known
 * clients never meet it, and a client that renders it as "wrong password" hides the cause.
 * Byte-identical for a registered and an unregistered address: it is decided before the lookup.
 */
const signInSlowed = (until: Date): ServiceError => new ServiceError(
  "sign_in_slowed", 429,
  "Sign-in to this address is slowed after many failed attempts from different places. Try again in a few minutes.",
  { retryAfter: Math.max(1, Math.ceil((until.getTime() - Date.now()) / 1000)) },
);

/** One counter's rule: how many attempts, over what window, locked how long, refused how. */
interface ThrottlePolicy {
  max: number;
  windowMs: number;
  lockoutMs: number;
  refuse: (until: Date) => ServiceError;
}

/** A user id no row can carry — the unknown-address branch's twin reads (`login`). */
const NO_USER = "00000000-0000-0000-0000-000000000000";

/** A user id's shape, checked before it is bound as a uuid. */
const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A security notice is owed at most once per key per day (`noteNotice`). */
const NOTICE_RETRY_MS = 5 * 60_000;
export const NOTICE_EVERY_MS = 24 * 60 * 60 * 1000;

/**
 * The deployment cannot identify clients, so it will not accept anonymous account creation. 503
 * rather than 429 on purpose: nothing about THIS caller is being rate-limited, and "too many
 * signups from your connection" to the first visitor of the day would be a false explanation of a
 * deployment fault. `clientIp` returns `""` when no trusted platform header is present, and with
 * the gate open nothing else bounds registration — so the open path closes and the invite path,
 * which an operator controls, keeps working.
 */
const signupUnavailable = (): ServiceError => new ServiceError(
  "signup_unavailable", 503,
  "Open signup is unavailable on this deployment right now. If you have an invite code, " +
  "it still works — otherwise please try again later.",
);

/** The capacity valve tripped. The client routes to the waitlist on this code. */
const signupCapacityReached = (): ServiceError => new ServiceError(
  "signup_capacity", 503,
  "ohmail is full for now. Join the list and we will let you in as soon as a place opens.",
);

/**
 * ONE sentence for every way a verification link can fail to be live. Unknown, expired, already
 * used, the wrong `purpose`, blank, and the loser of a race all get this: the remedy is the same
 * in every case (ask for another link), and the distinctions are only ours to know. "Already
 * used" especially must not be distinguishable — a token that appears in a mail also appears in
 * scanner and proxy logs, and telling whoever presents it second that it WAS real confirms the
 * address has an account: the oracle, one endpoint over. The same reasoning `invites.ts` applies
 * to `revoked` vs `expired`.
 */
const invalidVerification = (): ServiceError => new ServiceError(
  "invalid_token", 400,
  "This verification link is not valid any more. Links work once and expire; " +
  "sign in and we will send you a fresh one.",
);

const livePasswordReset = (digest: string, now: Date) => and(
  eq(loginTokens.tokenHash, digest), eq(loginTokens.purpose, PASSWORD_RESET_PURPOSE),
  isNull(loginTokens.consumedAt), gt(loginTokens.expiresAt, now),
);

/** How many of a person's newest sessions the drain looks through for the one a notice is about. */
const SIGN_IN_NOTICE_SCAN = 200;

/** One notice per sign-in: its session, as a digest, because a throttle key names no row. */
const signInNoticeKey = (sessionId: string): string =>
  `${THROTTLE_PREFIX.notice}signin:${sha256(sessionId).toString("hex").slice(0, 32)}`;

/** One notice per changed password that could not be told at once: each change is news of its own. */
const passwordNoticeKey = (userId: string, at: Date): string =>
  `${THROTTLE_PREFIX.notice}password:${sha256(`${userId}:${at.getTime()}`).toString("hex").slice(0, 32)}`;

const invalidPasswordReset = (): ServiceError => new ServiceError(
  "invalid_token", 400, "This link has expired or was already used. Ask for a new one.",
);

const RESET_REUSE_MS = 5 * 60_000;

/**
 * The `purpose` a desktop handoff code is stored under in `login_tokens`.
 *
 * The third value that column carries, beside `login` and `email_verify`. Every query that
 * reads the table filters on ONE of them, which is what makes the three mutually invisible:
 * {@link AuthService.peekLoginToken} sees only `login`, `MailService.consumeEmailVerification`
 * only `email_verify`, {@link AuthService.claimDesktopLink} only this. Exported so a second
 * literal cannot drift from it the way the import comment on {@link EMAIL_VERIFY_PURPOSE} warns.
 */
export const DESKTOP_LINK_PURPOSE = "desktop_link";

/**
 * ONE sentence for every way a desktop handoff code can fail to be live. Unknown, expired,
 * already claimed, wrong `purpose`, blank, over-long, and the loser of a race all get this — same
 * rule as {@link invalidVerification}: the remedy is identical (ask the browser for a fresh
 * code), and distinguishing "already used" from "never existed" tells the second presenter it was
 * real. 400 and not 401: nothing is being authenticated, and a 401 on a route the desktop calls
 * before it holds any session reads, to every generic client in between, as "your session
 * expired".
 */
const invalidDesktopCode = (): ServiceError => new ServiceError(
  "invalid_code", 400,
  "That code is not valid any more. Codes work once and expire after a couple of minutes; " +
  "ask for a fresh one in the browser.",
);

/** The per-IP attempt bound on the claim, as a slot claim. See `ip-throttle.ts` for the shape. */
const desktopClaimRateLimited = (): ServiceError => new ServiceError(
  "rate_limited", 429,
  "Too many attempts from this connection. Give it a few minutes and try again.",
);

/**
 * A PKCE S256 challenge, and nothing else: 43 characters of base64url, which is what the SHA-256
 * of anything is once base64url-encoded without padding.
 *
 * EXACT rather than a range, because there is exactly one thing this value may be. A caller that
 * sends 42 characters, or padding, or a hex digest, is a caller doing something other than S256,
 * and the honest answer is to say so — see {@link invalidDesktopChallenge} for why the tempting
 * alternative is dangerous.
 */
const DESKTOP_CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/;

/**
 * The mint's refusal of a challenge it cannot use. The obvious implementation ignores a malformed
 * challenge and mints an ordinary unbound code — a SILENT DOWNGRADE: the app believes the code is
 * worthless without its verifier and hands it to a URL scheme any program can claim, with every
 * party thinking the binding is on. Refusing makes the disagreement visible at the only moment
 * anybody can act on it. Distinct from {@link invalidDesktopCode} with no enumeration concern:
 * this is only reachable by a caller holding a live session past the step-up gate, and it names a
 * fault in that caller's own request.
 */
const invalidDesktopChallenge = (): ServiceError => new ServiceError(
  "invalid_challenge", 400,
  "That link request is not one this browser can complete. Open the page again from the app.",
);

/** A sign-in on an account erased under it: the answer its credentials give once it is gone. */
const refusedSignIn = (): never => {
  throw credentialRefused("invalid email or password");
};

/**
 * THE SECOND FACTOR'S SIGN-IN, FENCED: the first step burned and the session written in ONE
 * transaction on the user's account, as the recovery code's spend has always been. Committed apart, a
 * revoke landing between the two found the first step spent and no session yet, and the session
 * written after it outlived the revoke ({@link AuthService.voidPendingGrants}). An account erased
 * under the sign-in answers what a spent first step answers.
 */
const firstStepFence = (accountId: string) => ({
  accountId, onErased: (): never => { throw credentialRefused("login session expired"); },
});

/**
 * The `purpose` a desktop APPROVAL request is stored under — the fourth value, mutually invisible
 * to the other three by the same query rule. The only purpose whose row may carry no user (cloud
 * 0042's CHECK): the desktop asks before anybody has confirmed, and the confirm binds it.
 */
export const DESKTOP_APPROVAL_PURPOSE = "desktop_approval";

/** Every purpose but the approval is bound (cloud 0042's CHECK), so a NULL user is a broken row. */
function boundUserId(userId: string | null): string {
  if (userId === null) throw new ServiceError("internal", 500, "a sign-in token names no user");
  return userId;
}

/** Wrong verifiers a request survives; the fifth kills it (`revoked_at`), audited. */
export const DESKTOP_APPROVAL_MAX_ATTEMPTS = 5;

/** How long a pending claim asks the desktop to wait before it polls again. */
export const DESKTOP_APPROVAL_POLL_MS = 2_000;

/** The request id is the row's uuid: 122 random bits, shape-checked before any query. */
const APPROVAL_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The device-row label when the claimant sent no name — the auto-mint spellings. */
const APPROVAL_DEVICE_LABELS: Readonly<Record<string, string>> = {
  "macos": "ohmail for Mac", "desktop-macos": "ohmail for Mac",
  "desktop-linux": "ohmail for Linux", "desktop-windows": "ohmail for Windows",
  "mobile-ios": "ohmail for iPhone", "mobile-android": "ohmail for Android",
};

/** What the page calls the claimant's platform, from the claim kind's closed set — never caller text. */
const APPROVAL_PLATFORM: Readonly<Record<string, string>> = {
  "macos": "macOS", "desktop-macos": "macOS", "desktop-linux": "Linux", "desktop-windows": "Windows",
  "mobile-ios": "iOS", "mobile-android": "Android",
};

/**
 * What a browser approval may say it is: the desktop's kinds, and a phone's. A phone that signs in through the
 * browser instead of scanning a code makes the same device row a pairing redeem makes (whose kind is the same
 * anonymous declaration); the mint pins `surface: "native"` for every kind, so the kind names the row and nothing
 * about the credential.
 */
const APPROVAL_KINDS: ReadonlySet<string> = new Set<string>([...DESKTOP_CLAIM_KINDS, "mobile-ios", "mobile-android"]);
const PHONE_APPROVAL_KINDS: ReadonlySet<string> = new Set(["mobile-ios", "mobile-android"]);

/** The approval's kind: {@link APPROVAL_KINDS}, absent meaning the legacy desktop `"macos"`. */
function approvalKind(raw: unknown): DeviceKind {
  if (raw === undefined) return "macos";
  if (typeof raw !== "string" || !APPROVAL_KINDS.has(raw)) throw invalidDeviceKind(APPROVAL_KINDS);
  return raw as DeviceKind;
}

/** The desktop's own name for itself, made safe to show: no control or bidi characters, 64 at most. */
function approvalLabel(raw: unknown): string {
  if (raw !== undefined && raw !== null && typeof raw !== "string") {
    throw new ServiceError("validation_failed", 400, "label must be text");
  }
  const clean = (typeof raw === "string" ? raw : "")
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return [...clean].slice(0, 64).join("");
}

/** The claimant's kind — `claimDesktopLink`'s closed set and its legacy default. */
function desktopClaimKind(raw: unknown): DeviceKind {
  if (raw === undefined) return "macos";
  if (typeof raw !== "string" || !DESKTOP_CLAIM_KINDS.has(raw)) throw invalidDeviceKind(DESKTOP_CLAIM_KINDS);
  return raw as DeviceKind;
}

/** No enrollment, a stale or superseded replacement: one sentence, so the three are one oracle. */
const noTotpEnrollment = (): ServiceError => new ServiceError(
  "unprocessable", 422, "no TOTP enrollment in progress",
);

/**
 * The approval's refusals, one sentence each, keyed as the page and the desktop word them. A row
 * bound to ANOTHER account is `approvalNotFound` whatever its state, so no answer tells a second
 * account anything about a request it does not hold.
 */
const approvalNotFound = (): ServiceError => new ServiceError(
  "not_found", 404, "There is no sign-in request here for this account.",
);
const approvalExpired = (): ServiceError => new ServiceError(
  "approval_expired", 410, "This request has expired. Start again from your computer.",
);
const approvalUsed = (): ServiceError => new ServiceError(
  "approval_used", 410, "This request was already used.",
);
const approvalDenied = (): ServiceError => new ServiceError(
  "approval_denied", 410, "This request was declined in the browser.",
);
const approvalWrongVerifier = (): ServiceError => new ServiceError(
  "invalid_approval", 400, "This request cannot be completed from here.",
);

/** The state a request row is in, read in one order by every door (read, confirm, deny, claim). */
type ApprovalRow = {
  userId: string | null; approvedAt: Date | null; consumedAt: Date | null;
  revokedAt: Date | null; expiresAt: Date; attempts: number;
};
/** Both directions share the request's attempt limit. The caller holds the row lock. */
async function recordApprovalMistake(db: Tx, row: { id: string; attempts: number }, now: Date): Promise<boolean> {
  const attempts = row.attempts + 1;
  const expired = attempts >= DESKTOP_APPROVAL_MAX_ATTEMPTS;
  await db.update(loginTokens).set({ attempts, ...(expired ? { revokedAt: now } : {}) })
    .where(eq(loginTokens.id, row.id));
  return expired;
}

function approvalRefusal(row: ApprovalRow, now: Date): ServiceError | null {
  if (row.revokedAt) return row.attempts >= DESKTOP_APPROVAL_MAX_ATTEMPTS ? approvalExpired() : approvalDenied();
  if (row.consumedAt) return approvalUsed();
  if (row.expiresAt.getTime() <= now.getTime()) return approvalExpired();
  return null;
}

/**
 * The open path's "this address already has an account" signal — thrown INSIDE the registering
 * transaction, caught immediately outside. A `return null` produced a 500 on concurrent duplicate
 * signups (`invite-consumption.concurrency.pg.test.ts`; invisible on single-connection PGlite):
 * once a statement fails, the Postgres transaction is ABORTED and even `COMMIT` fails, so
 * catching the `users_email_unique_idx` violation and returning asked the driver to commit an
 * aborted transaction — a 500 on the one credential-free endpoint, the enumeration oracle as a
 * status code. Throwing unwinds properly, and the catch sits outside `inTransaction`, where the
 * mail must be sent from anyway. A private sentinel: `register` is the only thrower and catcher.
 */
class AddressAlreadyRegistered extends Error {
  constructor() { super("address already registered"); }
}

/**
 * The burn lost its race — another presentation of the same recovery code took the row between
 * the SELECT and the UPDATE. Thrown from inside the spend's transaction so the whole spend
 * unwinds; the counted 2FA failure is written OUTSIDE it, where a rollback cannot take it. A
 * private sentinel: `spendRecoveryCode` is the only thrower, `recoveryVerify` the only catcher.
 */
class RecoveryCodeAlreadySpent extends Error {
  constructor() { super("recovery code already spent"); }
}

/**
 * Is this a Postgres unique-violation on `constraint`?
 *
 * SQLSTATE `23505`, matched on the driver's own `code`/`constraint` fields rather than on
 * the message text, which is localised and version-dependent. PGlite and postgres-js both
 * surface these, and both spell them the same way; the `constraint` check is what keeps this
 * from swallowing an unrelated violation (a duplicate `credentials.user_id`, say) and
 * reporting it as a taken address.
 */
function isUniqueViolation(e: unknown, constraint: string): boolean {
  if (typeof e !== "object" || e === null) return false;
  const err = e as { code?: unknown; constraint_name?: unknown; constraint?: unknown };
  if (err.code !== "23505") return false;
  const name = typeof err.constraint === "string" ? err.constraint
    : typeof err.constraint_name === "string" ? err.constraint_name : "";
  return name === constraint;
}

/** Foreign-key refusal, either from the driver or wrapped by the query builder. */
function isForeignKeyViolation(e: unknown): boolean {
  const err = e as { code?: unknown; cause?: { code?: unknown } } | null;
  return (err?.code ?? err?.cause?.code) === "23503";
}

/**
 * The decoy password hash of the constant-time unknown-email path, memoized PER HASHER rather
 * than per instance. It was a lazy per-instance field, and `apps/web` builds a fresh AuthService
 * per request: an unknown email paid `hash()` + `verify()` (two scrypts) per request while a
 * known one paid `verify()` only — a systematic ~2× timing oracle for account existence, in the
 * code path whose comment promises constant time. The hasher is a process-wide singleton, so
 * keying on it makes the decoy a once-per-process cost, warm by the first login.
 */
const DECOY_HASHES = new WeakMap<PasswordHasher, Promise<string>>();
function decoyHashFor(hasher: PasswordHasher): Promise<string> {
  let p = DECOY_HASHES.get(hasher);
  if (!p) {
    p = hasher.hash(`decoy-${randomUUID()}`);
    // A rejected promise must not be cached forever, or every later unknown-email
    // login would 500 instead of 401.
    p.catch(() => DECOY_HASHES.delete(hasher));
    DECOY_HASHES.set(hasher, p);
  }
  return p;
}

/** OAuth authorize query. */
export interface AuthorizeQuery {
  response_type: "code";
  client_id: string;
  redirect_uri: string;
  code_challenge: string;
  code_challenge_method: "S256";
  state: string;
  scope?: string;
}
export interface TokenBodyAuthCode {
  grant_type: "authorization_code";
  code: string;
  redirect_uri: string;
  client_id: string;
  code_verifier: string;
}
export interface TokenBodyRefresh {
  grant_type: "refresh_token";
  refresh_token: string;
  client_id: string;
}

/**
 * AuthService — register, two-step login, WebAuthn + TOTP + recovery codes, native OAuth2 PKCE,
 * step-up, lockout, and audit; constructed with injectable {@link AuthDeps} so the surface is
 * hermetic. The session MACHINERY (establish, refresh rotation with reuse detection, family
 * revocation, logout, devices, `establishPairedDevice`) lives on {@link SessionLifecycle}, which
 * this class extends and the desktop engine runs on its own. This class is the identity CEREMONY
 * on top, overriding the base's three hosted hooks (`audit`, `throttleReset`, `twofaEnrolled`)
 * with the real cloud-half reads and writes.
 */
export class AuthService extends SessionLifecycle {
  /** Every throttle key naming an address or a client goes through this — see `throttle-keys.ts`. */
  private readonly keys: ThrottleKeys;

  constructor(private readonly deps: AuthDeps) {
    super(deps);
    this.keys = throttleKeysFor(deps.keyProvider);
    // Fail fast, at construction, on an unshippable WebAuthn config: zero
    // origins, a malformed one, or an `rpID` that is not a registrable-domain suffix
    // of every allowed origin. Every such deployment would answer 200 at options
    // time and then have the BROWSER refuse the ceremony — an outage that only
    // manifests on a user's device. `makeAuthConfig` validates too; this covers a
    // hand-built config literal.
    assertOriginConfig(deps.config);
    // An absent or non-finite TTL makes `now - started <= ttl` false for every pending, so every
    // replacement would be refused as stale while looking healthy. A boot failure instead.
    const ttl: unknown = deps.config.totpPendingTtlMs;
    if (typeof ttl !== "number" || !Number.isFinite(ttl) || ttl <= 0) {
      throw new Error(`AuthConfig.totpPendingTtlMs must be a positive finite number of milliseconds (got ${String(ttl)})`);
    }
    // Warm the decoy hash off the constructor (never awaited) so the unknown-email
    // path is never the one that pays for it. See {@link decoyHashFor}.
    void decoyHashFor(deps.passwordHasher);
  }

  // ── Registration & first factor ────────────────────────────────────────────

  /**
   * Create the account+user and mint the ENROLLMENT-SCOPED session for 2FA enrollment. The invite
   * is a ROW consumed in THIS transaction (migration 0020, email-bound): a failure un-burns it;
   * the throttle writes stay OUTSIDE (a rolled-back counter is a free retry). `cfg.inviteCodes`
   * is only the operator bootstrap. Under `publicSignup` the branch is on whether a code was
   * OFFERED — a revoked code must still refuse. The OPEN path answers a constant 202
   * (`RegistrationPending`, no session); the INVITE path is unchanged, 201/409 included — email
   * binding makes that 409 a fact about the caller. `email_verified_at` is stamped only when the
   * consumed ROW confers it; the bootstrap never stamps.
   */
  async register(
    ctx: ServiceContext,
    b: { email: string; password: string; displayName: string; inviteCode?: string; locale?: unknown },
  ): Promise<RegistrationResult> {
    // Normalized AND shape-checked: while signup was invite-only the invite row was doing the
    // second job without being asked. See {@link requireEmail}.
    const email = requireEmail(b.email);
    // The 12-character minimum the signup form advertises, applied where a caller cannot
    // skip it, plus a ceiling so a public endpoint cannot be made to scrypt a megabyte.
    // See {@link requirePassword}.
    requirePassword(b.password);
    requireField(b.displayName, "displayName");

    // ── PUBLIC SIGNUP: THE ONE GATE THAT MOVED ──────────────────────────────────────────
    //
    // The branch is on whether a code was OFFERED, never on whether one was REQUIRED. That
    // distinction is the whole safety of this flag: "the gate is open, so skip the invite
    // logic" would make a REVOKED code succeed — and revocation is the documented remedy
    // for a leaked or misdirected invite, so it would quietly stop being one.
    //
    // `openGate` is therefore true only when public signup is on AND the caller offered
    // nothing. An offered code takes the invite path below, byte for byte, in both modes.
    const offeredCode = typeof b.inviteCode === "string" ? b.inviteCode.trim() : "";
    const openGate = this.cfg.publicSignup && offeredCode.length === 0;
    const inviteCode = openGate ? "" : normalizeInviteCode(requireField(b.inviteCode, "inviteCode"));
    /* The signup locale is carried into the account row in this transaction. The mail helper keeps its
       historical English fallback for malformed or absent values, while the stored account preference only
       accepts the closed service set and never stores the default. */
    const accountLocale = b.locale === "de" && SUPPORTED_LOCALES.includes(b.locale) ? "de" : null;

    const db = asTx(ctx);
    // Rate limit, OUTSIDE the transaction below so a refusal is never rolled back — a rolled-back
    // attempt counter is a free retry. Attempts count against the register keys, never the login
    // keys. The counter is a SLOT CLAIM answering 429 `rate_limited`, not the lockout's
    // 423 `account_locked` — "too many failed attempts" was false in every word on an endpoint
    // whose purpose is that no account exists yet (`ip-throttle.ts`). An unknown IP: skip when
    // gated, refuse when open. `clientIp` is `""` without a trusted platform header, and keying a
    // limiter on `""` is an outage — one shared bucket for the whole deployment. Invite-era
    // registration was bounded by the email-bound invite row instead; with the gate OPEN there is
    // no other bound, so an unidentifiable client refuses. The invite path still works.
    const ip = (ctx.ip ?? "").trim();
    if (ip.length > 0) {
      // One counter PER PATH, chosen with its ceiling by `openGate` — whether THIS request takes
      // the open path — never by `publicSignup`, the deployment mode: an offered code takes the
      // invite path in both modes. The paths share no slots, so strangers' open signups from one
      // NAT cannot spend a live, operator-issued invite's ceiling, nor invites the open path's.
      // Both keys stay under `register:ip:`, the prefix the prune sweeps.
      const slot = openGate
        ? { namespace: "register:ip:open", max: this.cfg.maxPublicRegistrationsPerWindow }
        : { namespace: "register:ip:invite", max: this.cfg.maxRegistrationsPerWindow };
      const claimed = await reserveIpSlot(db, this.keys, {
        ...slot, ip, now: ctx.now(), windowMs: this.cfg.failureWindowMs,
      });
      if (!claimed) throw registrationRateLimited();
    } else if (openGate) {
      throw signupUnavailable();
    }

    // No mailer + open gate: refuse — the inversion of the open gate's own reasoning. The gate
    // originally shipped BECAUSE mail was dark; now the mail is the funnel (the response is
    // constant, the mail carries the only continuation), so creating an account whose
    // verification link can never be sent is a row that looks like a signup and whose owner was
    // told to check an inbox nothing will arrive in. `signup_unavailable` is the right sentence:
    // the DEPLOYMENT cannot complete an open signup, and the invite path — which needs no mail —
    // still works. Checked BEFORE the password hash so a misconfigured deployment does not spend
    // ~100 ms of scrypt per probe.
    if (openGate && !this.deps.mail) throw signupUnavailable();

    // Hash the password BEFORE the transaction opens: scrypt is deliberately slow
    // (~100 ms), and holding the invite row's write lock across it would serialize
    // every concurrent redemption of that code behind one CPU-bound operation.
    const passwordHash = await this.deps.passwordHasher.hash(b.password);

    // The transaction decides WHAT HAPPENED; the mail is sent afterwards, outside it. `null`
    // means "already registered", which on the open path is not an error and must not be one — a
    // throw becomes a status code, and a status code is the oracle; the code below turns it into
    // the same 202 a fresh signup gets. The sends are NOT inside `inTransaction`: a mail is a
    // network call with its own timeout, and holding a Postgres transaction (and its connection,
    // on a small serverless pool) across one is a self-inflicted outage — and a mail failure can
    // then never roll back a committed account.
    const registration = registrationContext(ctx);
    const created = await this.inTransaction(registration, async (txCtx) => {
      assertBinding(txCtx.db, null);
      await rebindTx(txCtx.db, { key: email });
      const tx = asTx(txCtx);

      // (1) THE INVITE, consumed atomically — when one was offered. `consumedByUserId` is
      // filled in after the user exists; the row is claimed first so two racing redemptions
      // cannot both proceed to create an account.
      //
      // `openGate` skips this block entirely, and that is the ONLY thing public signup
      // changes here. When a code IS present the code below is unchanged in both modes, so
      // a used, expired, revoked or wrongly-bound invite refuses identically whether or not
      // the deployment would have let this person in without one.
      const outcome = openGate
        ? null
        : await consumeInvite(tx, { code: inviteCode, email, now: ctx.now() });
      if (outcome && !outcome.ok) {
        // The static bootstrap is reachable ONLY when no invite row carries this code.
        // A code that IS an invite — used, expired, or bound elsewhere — keeps its own
        // answer, so a bootstrap code can never launder a refusal into a success.
        if (!(outcome.refusal === "unknown" && this.cfg.inviteCodes.has(inviteCode))) {
          throw inviteError(outcome.refusal);
        }
      }

      // The capacity valve, on the open path only. An invited person was chosen by an operator —
      // minting the invite WAS the capacity decision; past the cap a stranger goes to the
      // waitlist. SOFT, said out loud: this read and the insert share a transaction, but under
      // READ COMMITTED two concurrent registrations both see `cap - 1` and both proceed. A hard
      // cap needs a serialized counter row — a write lock on every signup, to enforce a number
      // chosen as a rough limit.
      if (openGate && this.cfg.publicSignupCap !== null) {
        // scoped-by: a global capacity COUNT at sign-up — a number, no row content crosses accounts
        const [taken] = await tx.select({ n: count() }).from(accounts);
        if ((taken?.n ?? 0) >= this.cfg.publicSignupCap) throw signupCapacityReached();
      }

      // The address. On the INVITE path this is reachable only by a caller who proved they hold
      // an invite for THIS address. On the OPEN path a taken address is NOT a refusal — a refusal
      // is a status code and a status code is the oracle — so it becomes the private sentinel the
      // code after the transaction turns into the same 202. This READ is the polite refusal, not
      // the guarantee: under READ COMMITTED two concurrent registrations both select nothing, and
      // `UNIQUE (account_id, email)` can never catch them because each inserts its own fresh
      // `accounts` row first. The guarantee is `users_email_unique_idx` (migration 0021), and the
      // catch below turns its violation back into the same sentence instead of a 500.
      const existing = await tx.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
      if (existing.length > 0) {
        // ON THE OPEN PATH THIS IS NOT AN ERROR, but it still has to unwind the
        // transaction rather than return: see {@link AddressAlreadyRegistered}. The invite path
        // keeps `emailTaken` (#8).
        throw openGate ? new AddressAlreadyRegistered() : emailTaken(true);
      }

      const accountId = randomUUID();
      // Open signup carries no session back. Invite signup must not replace another account's session.
      if (!openGate) refuseCrossAccountCredential(ctx, accountId);
      const accountDb = await rebindTx(txCtx.db, { account: accountId, key: email });
      await tx.insert(accounts).values({ id: accountId, name: b.displayName });
      // FENCED BY CREATION: no erasure can stamp a row before the transaction that inserts it commits.
      markFenced(accountDb, accountId);
      if (this.cfg.autoSuggestAtSignup || accountLocale !== null) {
        const settingsTx = bridgeTx(accountDb) as LedgerTx;
        const now = ctx.now();
        await settingsTx.insert(accountSettings).values({
          accountId,
          ...(this.cfg.autoSuggestAtSignup ? { autoSuggestAt: now } : {}),
          ...(accountLocale !== null ? { locale: accountLocale } : {}),
          updatedAt: now,
        });
        await recordSettingsChange(settingsTx, accountId);
      }
      const [user] = await tx.insert(users).values({
        accountId, email, displayName: b.displayName,
        // #9 — a consumed ROW that PROVES control is the only thing that stamps: mailed invites
        // and the first-boot setup invite carry `confers_verified = true`, a user's
        // pairing-minted invite carries `false` (its holder typed the address; nothing was
        // mailed), the unbound `cfg.inviteCodes` bootstrap has no row at all, and an open-gate
        // signup certainly does not. The flag comes from the invite row's own RETURNING —
        // never from the request.
        emailVerifiedAt: outcome?.ok && outcome.confersVerified ? ctx.now() : null,
      }).returning().catch((e: unknown) => {
        // The race arrived here. One of the two transactions is rolling back — including
        // its invite consumption, which is exactly why `consumeInvite` runs inside this
        // transaction: the loser's invite is un-burned and works on the retry.
        //
        // THE LOSER MUST ANSWER LIKE EVERY OTHER TAKEN ADDRESS ON THE OPEN PATH. This
        // catch used to throw `emailTaken` unconditionally, which left the oracle alive in the
        // one branch nothing sequential can reach: two simultaneous open-path registrations for
        // one address, and the loser answers 409 while every prober gets 202. Both branches now
        // reach the same 202 — and the throw is what makes that WORK rather than 500, because
        // this statement has already aborted the transaction (see the sentinel's doc).
        if (isUniqueViolation(e, "users_email_unique_idx")) {
          throw openGate ? new AddressAlreadyRegistered() : emailTaken(true);
        }
        throw e;
      });
      await tx.insert(credentials).values({ userId: user!.id, accountId: user!.accountId, passwordHash, algo: "scrypt" });

      if (outcome?.ok) {
        await tx.update(invites).set({ consumedByUserId: user.id }).where(eq(invites.id, outcome.inviteId));
      }
      // Close the funnel. A no-op for anyone who registered without ever signing up.
      await tx.update(waitlist)
        .set({ registeredAt: ctx.now(), updatedAt: ctx.now() })
        .where(eq(waitlist.email, email));

      // The INVITE path gets its session here, inside the transaction, exactly as before. The
      // open path does not get one at all, so it only needs to carry the new user out.
      return openGate
        ? { openUserId: user!.id, accountId }
        : await this.establishEnrollment({ ...txCtx, db: accountDb, accountId }, user!);
    }).catch((e: unknown) => {
      // The ONLY thing caught here is the open path's "already registered" sentinel, and it is
      // caught OUTSIDE the transaction so the rollback has already happened. Everything else —
      // `emailTaken` on the invite path, an invite refusal, a driver fault — propagates.
      if (e instanceof AddressAlreadyRegistered) return null;
      throw e;
    });

    // ── The invite path: unchanged, and it returns before any mail is considered ────────
    if (created !== null && !("openUserId" in created)) return created;

    // The open path: ONE mail, then the SAME answer either way. `created === null` means already
    // registered — from the read OR the concurrent unique-violation, which is why both throw the
    // same sentinel. Both branches send exactly one mail through the same `unsolicited`
    // per-recipient budget (`MailQuota`) — a constant response with a branch-dependent side
    // effect is not constant — then return identical `RegistrationPending`. A FAILED send does
    // not fail the request or strand the signup: the account is reachable by the re-entry path
    // (`POST /auth/login` re-mints an enrollment session at zero factors) and the wizard offers a
    // resend, so a mail outage costs one sign-in, never an account. `mailed` is for callers
    // inside the trust boundary; the route must never put it on the wire.
    const mail = this.deps.mail!;
    // The signup screen's language, for BOTH mails alike: a member of the closed set, or English.
    const locale = mailLocaleOf(b.locale);
    const result = created === null
      ? await mail.sendAccountExists(ctx, { to: email, locale })
      : await mail.issueEmailVerification(credentialContext(ctx, created.accountId), {
          userId: created.openUserId, to: email, locale,
        });
    return { status: "verification_pending", mailed: result.status === "sent" };
  }

  /**
   * Prove an address: a token MAILED to it PLUS the account's password. Token-only is an
   * account-takeover primitive: an attacker registers the victim's address with a chosen
   * password, enrolls their own factor via re-entry, and the victim's innocent click stamps
   * `email_verified_at` on the ATTACKER's account. The password closes it — the two credentials
   * are held by different people in every abuse — and makes link-prefetching scanners harmless.
   * The throttle is MANDATORY: this verifies a password, so it claims the SAME keys `login` uses.
   * The session is minted only at zero factors; otherwise `{status:"verified"}`. The token stays
   * `purpose='email_verify'`; consumption is `consumeEmailVerification`.
   */
  async verifyEmail(
    ctx: ServiceContext, b: { token?: unknown; password?: unknown },
  ): Promise<VerifyEmailResult> {
    const mail = this.deps.mail;
    if (!mail) {
      throw new ServiceError(
        "mail_unconfigured", 503,
        "Email verification is not available on this deployment.",
      );
    }
    const token = typeof b.token === "string" ? b.token.trim() : "";
    const password = requireField(b.password, "password");
    // A blank token is refused before any work — and with the SAME sentence a wrong one gets,
    // so "no token" and "not a real token" are one answer.
    if (token === "") throw invalidVerification();

    const digest = hashToken(token);
    const lookup = bridgeTx(keyedCredentialDb(ctx, digest));

    // PEEK first, so the password check has a user to run against. This reads the row WITHOUT
    // consuming it: a wrong password must not burn the link, or one mistyped attempt would cost
    // the user their only credential and force a resend.
    const [row] = await lookup.select({
      userId: loginTokens.userId, accountId: loginTokens.accountId, consumedAt: loginTokens.consumedAt,
    })
      .from(loginTokens)
      .where(and(
        eq(loginTokens.tokenHash, digest),
        eq(loginTokens.purpose, EMAIL_VERIFY_PURPOSE),
        gt(loginTokens.expiresAt, ctx.now()),
      ))
      .limit(1);
    if (!row?.accountId) throw invalidVerification();

    const owner = credentialContext(ctx, row.accountId);
    const db = asTx(owner);
    const user = await this.loadUser(db, boundUserId(row.userId));

    // The lockout on `login`'s client key, ahead of the scrypt verify so a locked-out client does
    // not spend our CPU, and RESERVED rather than read ({@link throttleReserve}). The link is
    // owner-only (it came by mail), so an identified client meets no address ceiling here; an
    // unknown one has no client key and meets the ceiling instead. A wrong password never touches
    // `user:<id>` — only a live second-factor lock there is honoured.
    const { pwKey, ceilingKey, hA } = this.passwordKeys(user.email, ctx);
    const guessKey = pwKey ?? ceilingKey;
    const guessPolicy = pwKey ? this.passwordPolicy() : this.ceilingPolicy();
    const replay = row.consumedAt !== null;
    try {
      if (pwKey) await this.throttleReserve(db, pwKey);
      else await this.reserveCeiling(db, ceilingKey, hA, async () => user);
      await this.throttleCheck(db, `user:${user.id}`);
    } catch (err) {
      if (replay && err instanceof ServiceError && (err.httpStatus === 423 || err.httpStatus === 429)) {
        throw invalidVerification();
      }
      throw err;
    }

    const cred = (await db.select().from(credentials).where(eq(credentials.userId, user.id)).limit(1))[0];
    const ok = await this.deps.passwordHasher.verify(password, cred?.passwordHash ?? await decoyHashFor(this.deps.passwordHasher)) && cred !== undefined;
    if (!ok) {
      await this.throttleLock(db, guessKey, guessPolicy);
      await this.audit(db, user, "login_failed", "password", ctx);
      // `login`'s exact sentence. The token is still live and still single-use.
      throw replay ? invalidVerification() : credentialRefused("invalid email or password");
    }

    await this.throttleRefund(db, guessKey, guessPolicy);
    // A receipt requires the current password and never opens an enrollment session.
    if (replay) {
      return this.inTransaction(owner, async (txCtx) => {
        const tx = asTx(txCtx);
        await lockUserRow(tx, user.id);
        if (!await this.passwordStillMatches(tx, user.id, cred!.passwordHash)) throw invalidVerification();
        const current = await this.loadUser(tx, user.id);
        if (current.emailVerifiedAt === null) throw invalidVerification();
        return { status: "already_verified" as const };
      }, { fence: { accountId: user.accountId, onErased: () => { throw invalidVerification(); } } });
    }
    const verifiedHash = await this.rehashIfStale(db, user.id, cred!.passwordHash, password);

    return this.inTransaction(owner, async (txCtx) => {
      const tx = asTx(txCtx);
      await lockUserRow(tx, user.id);
      if (!await this.passwordStillMatches(tx, user.id, verifiedHash)) {
        throw credentialRefused("invalid email or password");
      }
      const methods = await this.enrolledMethods(tx, user.id);
      if (methods.length === 0) refuseCrossAccountCredential(ctx, user.accountId);
      // CONSUME INSIDE the transaction that stamps, so the two cannot come apart: a crash
      // between them would otherwise spend the token without recording the proof, and the user
      // would hold a dead link for an account still refused at the gate.
      const consumed = await mail.consumeEmailVerification(txCtx, token);
      // Only one presentation can consume the link. Read the stamp again if the other
      // presentation won while this one was checking the password.
      if (!consumed) {
        const current = await this.loadUser(tx, user.id);
        if (current.emailVerifiedAt !== null) return { status: "already_verified" as const };
        throw invalidVerification();
      }
      if (consumed.userId !== user.id) throw invalidVerification();
      // Stamp the first confirmation only. A second valid link can be spent without
      // changing when the address was confirmed or issuing another enrollment session.
      const [stamped] = await tx.update(users)
        .set({ emailVerifiedAt: ctx.now() })
        .where(and(eq(users.id, user.id), isNull(users.emailVerifiedAt)))
        .returning({ id: users.id });
      if (!stamped) return { status: "already_verified" as const };
      await this.audit(tx, user, "email_verified", "password", ctx);

      // Login's own re-entry rule. See the header for why a factor changes the answer.
      if (methods.length === 0) return this.establishEnrollment(txCtx, user);
      return { status: "verified" as const };
    }, { fence: { accountId: user.accountId } });
  }

  /**
   * Send this session's owner another verification link. AUTHENTICATED, and that is what makes it
   * safe: an unauthenticated verification resend would expose a mail-bomb and enumeration surface. The recipient is
   * `users.email` for the session's own user; there is no parameter, and `issueEmailVerification`
   * refuses any other `to`. Both limiters, neither new: `reserveIpSlot` under `verify:ip` (429)
   * and the `unsolicited` per-recipient budget. An unknown IP does NOT refuse here: the session
   * is the identity. The response is uninformative — `{ ok: true }` whether sent, limited, or
   * already verified: a limiter readout on the wire is an oracle.
   */
  async resendVerification(ctx: ServiceContext, b?: { locale?: unknown }): Promise<{ ok: true }> {
    const userId = this.requireUser(ctx);
    const mail = this.deps.mail;
    if (!mail) {
      throw new ServiceError(
        "mail_unconfigured", 503,
        "Email verification is not available on this deployment.",
      );
    }
    const db = asTx(ctx);
    const ip = (ctx.ip ?? "").trim();
    if (ip.length > 0) {
      const claimed = await reserveIpSlot(db, this.keys, {
        namespace: "verify:ip",
        ip,
        now: ctx.now(),
        max: this.cfg.maxPublicRegistrationsPerWindow,
        windowMs: this.cfg.failureWindowMs,
      });
      if (!claimed) throw registrationRateLimited();
    }
    const user = await this.loadUser(db, userId);
    // Already proven ⇒ mint nothing. Re-issuing a live credential for an address that needs no
    // proof is pure downside, and the constant response means the caller cannot tell (nor do
    // they need to — the wizard reads `emailVerified` from `GET /auth/session`).
    if (user.emailVerifiedAt === null) {
      await mail.issueEmailVerification(ctx, { userId, to: user.email, locale: mailLocaleOf(b?.locale) });
    }
    return { ok: true };
  }

  /**
   * Public signup resend. It deliberately accepts the same two credentials used to confirm a
   * public signup, but always answers the same way and never reveals whether an address exists.
   */
  async resendVerificationPublic(
    ctx: ServiceContext,
    b: { email?: unknown; password?: unknown; locale?: unknown },
  ): Promise<{ ok: true }> {
    const mail = this.deps.mail;
    if (!mail) return { ok: true };
    const ip = (ctx.ip ?? "").trim();
    if (ip.length > 0) {
      const claimed = await reserveIpSlot(asTx(ctx), this.keys, {
        namespace: "verify:ip",
        ip,
        now: ctx.now(),
        max: this.cfg.maxPublicRegistrationsPerWindow,
        windowMs: this.cfg.failureWindowMs,
      });
      if (!claimed) return { ok: true };
    }
    const email = requireEmail(b.email);
    const password = requireField(b.password, "password");
    if ([...password].length > PASSWORD_MAX_LENGTH) return { ok: true };
    const key = isCredentialKey(email) ? email : null;
    const [user] = await bridgeTx(keyedCredentialDb(ctx, key))
      .select().from(users).where(eq(users.email, key ?? "")).limit(1);
    const owner = user ? credentialContext(ctx, user.accountId) : ctx;
    const db = asTx(owner);
    const [cred] = await db.select().from(credentials)
      .where(eq(credentials.userId, user?.id ?? NO_USER)).limit(1);
    const valid = await this.deps.passwordHasher.verify(
      password,
      cred?.passwordHash ?? await decoyHashFor(this.deps.passwordHasher),
    );
    if (!user || !cred || !valid || user.emailVerifiedAt !== null) return { ok: true };
    const liveBefore = await db.select({ id: loginTokens.id }).from(loginTokens).where(and(
      eq(loginTokens.userId, user.id),
      eq(loginTokens.purpose, EMAIL_VERIFY_PURPOSE),
      isNull(loginTokens.consumedAt),
      gt(loginTokens.expiresAt, ctx.now()),
    ));
    const issued = await mail.issueEmailVerification(owner, {
      userId: user.id,
      to: user.email,
      locale: mailLocaleOf(b.locale),
    });
    if (issued.status === "sent" && liveBefore.length > 0) {
      await this.inTransaction(owner, async (txCtx) => {
        const tx = asTx(txCtx);
        await tx.update(loginTokens).set({ consumedAt: txCtx.now() }).where(and(
          inArray(loginTokens.id, liveBefore.map(({ id }) => id)),
          isNull(loginTokens.consumedAt),
        ));
      }, { fence: { accountId: user.accountId, onErased: () => undefined } });
    }
    return { ok: true };
  }

  /** The public answer is independent of account existence and mail delivery. */
  async requestPasswordReset(ctx: ServiceContext, b: { email?: unknown; locale?: unknown }): Promise<void> {
    const email = requireEmail(b.email);
    const mail = this.deps.mail;
    if (!mail) throw new ServiceError("mail_unconfigured", 503, "Password reset is not available on this deployment.");

    const ip = (ctx.ip ?? "").trim();
    if (!ip || !await reserveIpSlot(asTx(ctx), this.keys, {
      namespace: "verify:ip",
      ip,
      now: ctx.now(),
      max: this.cfg.maxPublicRegistrationsPerWindow,
      windowMs: this.cfg.failureWindowMs,
    })) {
      throw new ServiceError("rate_limited", 429, "Too many reset requests from this connection. Try again in a few minutes.");
    }

    const key = isCredentialKey(email) ? email : null;
    const [user] = await bridgeTx(keyedCredentialDb(ctx, key))
      .select({ id: users.id, accountId: users.accountId }).from(users).where(eq(users.email, key ?? "")).limit(1);
    const subject = user ? credentialContext(ctx, user.accountId) : ctx;
    await mail.issuePasswordReset(subject, { userId: user?.id ?? null, to: email, locale: mailLocaleOf(b.locale) },
      async (tx, userId, digest, now, expiresAt) => {
        const pending = and(
          eq(loginTokens.userId, userId), eq(loginTokens.purpose, PASSWORD_RESET_PURPOSE), isNull(loginTokens.consumedAt),
        );
        // The mail service holds the user row through this check and any replacement.
        const [recent] = await tx.select({ id: loginTokens.id }).from(loginTokens).where(and(
          pending, gt(loginTokens.expiresAt, now), gt(loginTokens.createdAt, new Date(now.getTime() - RESET_REUSE_MS)),
        )).limit(1);
        if (recent) return false;
        await tx.update(loginTokens).set({ consumedAt: now }).where(pending);
        await tx.insert(loginTokens).values({
          userId, accountId: subject.accountId, tokenHash: digest, purpose: PASSWORD_RESET_PURPOSE, methods: [],
          createdAt: now, expiresAt,
        });
        return true;
      }, this.deps.afterAnswer);
  }

  /** Check that a reset can start without changing the link or credentials. */
  async checkPasswordReset(ctx: ServiceContext, token: unknown): Promise<void> {
    await this.findPasswordReset(ctx, token);
  }

  private async findPasswordReset(ctx: ServiceContext, input: unknown) {
    const token = typeof input === "string" ? input.trim() : "";
    if (token.length === 0 || token.length > BINDING_KEY_MAX) throw invalidPasswordReset();
    const digest = hashToken(token);
    const [row] = await bridgeTx(keyedCredentialDb(ctx, digest))
      .select({ userId: loginTokens.userId, accountId: loginTokens.accountId })
      .from(loginTokens).where(livePasswordReset(digest, ctx.now())).limit(1);
    if (!row?.accountId || !row.userId) throw invalidPasswordReset();
    refuseCrossAccountCredential(ctx, row.accountId);
    return { digest, accountId: row.accountId, userId: row.userId };
  }

  /** Burn the link and replace the password together. A reset never establishes a session. */
  async completePasswordReset(ctx: ServiceContext, b: { token?: unknown; password?: unknown }): Promise<void> {
    const { digest, accountId, userId } = await this.findPasswordReset(ctx, b.token);
    const subject = { ...credentialContext(ctx, accountId), sessionId: undefined };
    const passwordHash = await this.deps.passwordHasher.hash(requirePassword(b.password));

    const changed = await this.inTransaction(subject, async (txCtx) => {
      const tx = asTx(txCtx);
      await lockUserRow(tx, userId);
      const now = txCtx.now();
      const [burned] = await tx.update(loginTokens).set({ consumedAt: now })
        .where(livePasswordReset(digest, now)).returning({ id: loginTokens.id });
      if (!burned) throw invalidPasswordReset();
      const [swapped] = await tx.update(credentials).set({ passwordHash, algo: "scrypt", updatedAt: now })
        .where(eq(credentials.userId, userId)).returning({ id: credentials.id });
      if (!swapped) throw invalidPasswordReset();
      await this.revokeOtherSessions(txCtx, userId);
      const user = await this.loadUser(tx, userId);
      await this.audit(tx, user, "password_reset", "password", txCtx);
      return { email: user.email, at: now };
    }, { fence: { accountId, onErased: () => { throw invalidPasswordReset(); } } });
    await this.sendPasswordChangedNotice(subject, { id: userId, email: changed.email }, changed.at);
  }

  async login(ctx: ServiceContext, b: { email: string; password: string }): Promise<LoginResult> {
    const db = asTx(ctx);
    const email = requireField(b.email, "email").trim().toLowerCase();
    /**
     * {@link PASSWORD_MAX_LENGTH} applies here too, and it did not. Its rationale is about THIS
     * path's cost — scrypt is ~100 ms, run before the transaction, on a public route — yet
     * `login`, equally public and reached far more often, called `requireField` alone. Only the
     * MAXIMUM, not `requirePassword`'s minimum: a stored password shorter than today's policy
     * must still sign in, and nothing about the length of a SUBMITTED guess is a fact about the
     * account. Before the throttle reservation, so a malformed request burns no attempt, and
     * before scrypt, which is the cost being refused.
     */
    const password = requireField(b.password, "password");
    if ([...password].length > PASSWORD_MAX_LENGTH) {
      throw new ServiceError(
        "validation_failed", 400,
        `password must be at most ${PASSWORD_MAX_LENGTH} characters`,
      );
    }

    // THE KEYS (`throttle-keys.ts`), decided BEFORE the lookup so a registered and an unregistered
    // address meet the same statements. `pw:<hA>:<hC>` locks THIS client (423). `pwa:<hA>` counts
    // failures from clients that never signed in here and slows them past the ceiling (429); a
    // known client skips it. So a stranger holds only their own bucket, never the account holder's.
    // An unknown client has no `pw:` key and is never known: the ceiling alone bounds it.
    // RESERVED, not read — see {@link throttleReserve}.
    const { pwKey, ceilingKey, hA, hC } = this.passwordKeys(email, ctx);
    const known = hC !== null && await this.isKnownClient(db, hA, hC);
    const clientKey = !known && hC && `${THROTTLE_PREFIX.clientFailures}${hC}`;
    const clientPolicy: ThrottlePolicy = {
      max: this.cfg.maxClientFailures, windowMs: this.cfg.failureWindowMs, lockoutMs: this.cfg.failureWindowMs,
      refuse: () => new ServiceError("rate_limited", 429, "Too many sign-in attempts. Try again in a few minutes."),
    };
    const reserve = () => this.reservePasswordKeys(
      db, { pwKey, ceilingKey, hA }, known, () => this.noticeRecipient(ctx, email),
      clientKey ? { key: clientKey, policy: clientPolicy } : undefined,
    );
    await reserve();

    // An input the binder cannot carry follows the same unknown-address path.
    const key = isCredentialKey(email) ? email : null;
    const [found] = await bridgeTx(keyedCredentialDb(ctx, key))
      .select().from(users).where(eq(users.email, key ?? "")).limit(1);
    const user = found && (ctx.credentialDb || !ctx.accountId || ctx.accountId === found.accountId)
      ? found : undefined;
    const owner = user ? credentialContext(ctx, user.accountId) : ctx;
    const accountDb = asTx(owner);

    // THE UNKNOWN ADDRESS WALKS THE KNOWN ONE'S STATEMENTS: the factor-lock read and the credential
    // read run against a user id no row carries, and the verify runs against the decoy whenever
    // there is no stored hash, so status, statements and hash cost do not tell the two apart. A
    // password failure never touches `user:<id>`: that key is the second factor's.
    await this.throttleCheck(db, `user:${user?.id ?? NO_USER}`);
    const cred = (await accountDb.select().from(credentials)
      .where(eq(credentials.userId, user?.id ?? NO_USER)).limit(1))[0];
    const verified = await this.deps.passwordHasher.verify(
      b.password, cred?.passwordHash ?? await decoyHashFor(this.deps.passwordHasher));
    if (!verified || !user || !cred) {
      if (clientKey) await this.throttleLock(db, clientKey, clientPolicy);
      if (pwKey) await this.throttleLock(db, pwKey);
      if (!known) await this.throttleLock(db, ceilingKey, this.ceilingPolicy());
      if (user) await this.audit(accountDb, user, "login_failed", "password", owner);
      throw credentialRefused("invalid email or password");
    }

    // The password was right, so give the reservations back. Both paths below reach
    // `signInCompleted` on success, but the `twofa_required` return does NOT — and without a
    // refund a person who opens the 2FA screen `maxFailures` times without finishing would lock
    // their own client. See {@link throttleRefund} for why this is a decrement and never a reset.
    if (clientKey) await this.throttleRefund(db, clientKey, clientPolicy);
    if (pwKey) await this.throttleRefund(db, pwKey);
    if (!known) await this.throttleRefund(db, ceilingKey, this.ceilingPolicy());
    const verifiedHash = await this.rehashIfStale(accountDb, user.id, cred.passwordHash, b.password);

    // RE-ENTRY. Zero enrolled methods ⇒ there is no second factor to
    // challenge. This used to return `{twofa_required, methods: []}` and no endpoint
    // accepts a login token with zero methods, so a user who registered and closed
    // the tab was locked out permanently. The password holder instead gets the same
    // enrollment-scoped session `register` mints: it can do NOTHING but enroll a
    // first factor. This does not lower the bar — for a user with no second factor
    // the password IS the only factor in existence — and the per-user lockout
    // above still governs how many guesses that takes.
    // BOTH ARMS write a row keyed to the user (a session, a login token), so each opens on the
    // account row; one erased under it answers what its credentials answer once it is gone.
    const minted = await this.inTransaction<LoginResult | null>(owner, async (txCtx) => {
      const tx = asTx(txCtx);
      await lockUserRow(tx, user.id);
      if (!await this.passwordStillMatches(tx, user.id, verifiedHash)) return null;
      const methods = await this.enrolledMethods(tx, user.id);
      if (methods.length === 0) {
        refuseCrossAccountCredential(ctx, user.accountId);
        return this.establishEnrollment(txCtx, user);
      }
      const rawToken = generateToken();
      await tx.insert(loginTokens).values({
        userId: user.id, accountId: user.accountId,
        tokenHash: hashToken(rawToken),
        methods,
        purpose: "login",
        expiresAt: new Date(ctx.now().getTime() + this.cfg.loginTokenTtlMs),
      });
      return { status: "twofa_required", accountId: user.accountId, loginToken: rawToken, methods };
    }, { fence: { accountId: user.accountId, onErased: refusedSignIn } });
    if (!minted) {
      // What this sign-in checked is a wrong password now, and it is answered as one: counted (the
      // refund above is taken back), locked at the threshold, audited, refused in the same words.
      await reserve();
      if (clientKey) await this.throttleLock(db, clientKey, clientPolicy);
      if (pwKey) await this.throttleLock(db, pwKey);
      if (!known) await this.throttleLock(db, ceilingKey, this.ceilingPolicy());
      await this.audit(accountDb, user, "login_failed", "password", owner);
      throw credentialRefused("invalid email or password");
    }
    return minted;
  }

  /** Read after taking the user lock. A concurrent hash upgrade also has to finish before issuance. */
  private async passwordStillMatches(tx: Tx, userId: string, verifiedHash: string): Promise<boolean> {
    const [still] = await tx.select({ id: credentials.id }).from(credentials)
      .where(and(eq(credentials.userId, userId), eq(credentials.passwordHash, verifiedHash)))
      .limit(1).for("share");
    return still !== undefined;
  }

  /**
   * Session introspection. `scope` tells a resuming client (native especially)
   * whether it holds a full session or is still mid-enrollment, so it can route
   * itself back into the 2FA step without guessing from `twofaEnrolled`. It is
   * INFORMATIONAL: the privilege gate itself lives in `withSession`.
   *
   * `reuseSweeps`, only when there is something to tell ({@link openReuseSweeps}): how the copy a
   * sweep signed out hears why, once it signs in again. Best effort, never a 5xx.
   */
  async getSession(ctx: ServiceContext): Promise<{
    user: SessionUser; scope: SessionScope; locale?: string; device?: { id: string; label: string }; reuseSweeps?: ReuseSweep[];
  }> {
    if (!ctx.userId) throw new ServiceError("unauthorized", 401, "no active session");
    const db = asTx(ctx);
    const user = await this.sessionUser(db, ctx.userId);
    const minted = await this.sessionMinted(db, ctx);
    const scope = minted?.scope ?? "full";
    const current = {
      user, scope,
      ...(scope === "full" && minted?.locale ? { locale: minted.locale } : {}),
      ...(minted?.device ? { device: minted.device } : {}),
    };
    if (minted === null || scope !== "full" || !minted.recent) return current;
    try {
      const open = await this.openReuseSweeps(db, ctx, minted.createdAt);
      if (open.length === 0) return current;
      const clients = await this.sweptClients(db, ctx, open.map((s) => SWEPT_SESSION.exec(s.device ?? "")?.[1] ?? null));
      return {
        ...current,
        reuseSweeps: open.map((s, i) => ({ id: s.id, at: s.at.toISOString(), client: clients[i] ?? null })),
      };
    } catch (err) {
      authLog.error("auth_reuse_sweeps_unread", {
        requestId: ctx.requestId, err, reason: "the session read answered without the sweeps it would have listed",
      });
      return current;
    }
  }

  /**
   * `POST /auth/reuse-sweeps/ack`: OK on what this session was told. Only a sweep THIS session's
   * listing holds gets its one `refresh_reuse_acknowledged` row; the answer is the same either way.
   */
  async acknowledgeReuseSweeps(ctx: ServiceContext, body: { ids?: unknown }): Promise<void> {
    const raw = body?.ids;
    if (!Array.isArray(raw) || raw.length === 0 || raw.length > REUSE_SWEEPS_MAX || !raw.every(isUuid)) {
      throw new ServiceError("validation_failed", 400, `ids must be 1 to ${REUSE_SWEEPS_MAX} sweep ids`);
    }
    const ids = new Set(raw.map((id) => id.toLowerCase()));
    const userId = this.requireUser(ctx);
    await this.inTransaction(ctx, async (txCtx) => {
      const tx = asTx(txCtx);
      const minted = await this.sessionMinted(tx, ctx);
      if (minted === null || minted.scope !== "full" || !minted.recent) return;
      const told = (await this.openReuseSweeps(tx, ctx, minted.createdAt)).filter((s) => ids.has(s.id));
      if (told.length === 0) return;
      const [user] = await tx.select().from(users).where(eq(users.id, userId)).limit(1);
      if (!user) return;
      for (const s of told) {
        await this.audit(tx, user, "refresh_reuse_acknowledged", undefined, txCtx, `${REUSE_ACK_PREFIX}${s.id}`);
      }
    }, { fence: { accountId: ctx.accountId } });
  }

  /**
   * This session's scope and when it was minted, from its own row; `recent` is the database's
   * answer to "inside the sweep window", on the clock `created_at` was stamped with.
   */
  private async sessionMinted(
    db: Tx, ctx: ServiceContext,
  ): Promise<{ scope: SessionScope; locale: string | null; createdAt: Date; recent: boolean; device?: { id: string; label: string } } | null> {
    if (!ctx.sessionId || !ctx.userId) return null;
    const [row] = await db.select({
      scope: sessions.scope, createdAt: sessions.createdAt, locale: accountSettings.locale,
      device: { id: devices.id, label: devices.label },
      recent: sql<boolean>`${sessions.createdAt} > now() - make_interval(days => ${REUSE_SWEEP_WINDOW_DAYS})`,
    }).from(sessions).leftJoin(devices, and(
      eq(devices.id, sessions.deviceId), eq(devices.accountId, ctx.accountId), eq(devices.userId, ctx.userId),
    )).leftJoin(accountSettings, eq(accountSettings.accountId, sessions.accountId))
      .where(and(eq(sessions.id, ctx.sessionId), eq(sessions.userId, ctx.userId))).limit(1);
    if (!row) return null;
    const scope = sessionScopeOf(row.scope);
    return scope === null ? null : { scope, locale: row.locale, createdAt: row.createdAt, recent: row.recent === true, ...(row.device ? { device: row.device } : {}) };
  }

  /**
   * THE SWEEPS A FULL SESSION IS TOLD OF: this user's own sweeps of the window, stamped BEFORE the
   * session was minted (a session that already existed, a stolen one included, is never told), less
   * the acknowledged ones, newest first. All on the database's clock, as `auditOnce` measures.
   */
  private async openReuseSweeps(
    db: Tx, ctx: ServiceContext, mintedAt: Date,
  ): Promise<Array<{ id: string; at: Date; device: string | null }>> {
    const userId = this.requireUser(ctx);
    const swept = await db.select({ id: authEvents.id, at: authEvents.at, device: authEvents.device })
      .from(authEvents)
      .where(and(
        eq(authEvents.accountId, ctx.accountId), eq(authEvents.userId, userId),
        eq(authEvents.event, "refresh_reuse_revoked"),
        gt(authEvents.at, sql`now() - make_interval(days => ${REUSE_SWEEP_WINDOW_DAYS})`),
        lessThan(authEvents.at, mintedAt),
      ))
      .orderBy(desc(authEvents.at)).limit(REUSE_SWEEPS_SCAN);
    if (swept.length === 0) return [];
    const ackDevices = swept.map((s) => `${REUSE_ACK_PREFIX}${s.id}`);
    const acks = await db.select({ device: authEvents.device, at: authEvents.at }).from(authEvents)
      .where(and(
        eq(authEvents.accountId, ctx.accountId), eq(authEvents.userId, userId),
        eq(authEvents.event, "refresh_reuse_acknowledged"),
        inArray(authEvents.device, ackDevices),
      ));
    const acked = (s: { id: string; at: Date }): boolean =>
      acks.some((a) => a.device === `${REUSE_ACK_PREFIX}${s.id}` && a.at.getTime() >= s.at.getTime());
    return swept.filter((s) => !acked(s)).slice(0, REUSE_SWEEPS_MAX);
  }

  /**
   * What kind of client each swept session was, in order: its device's kind, `web` for a session no
   * device backs (a browser sign-in), `null` when the id did not read or the row is gone.
   */
  private async sweptClients(db: Tx, ctx: ServiceContext, ids: ReadonlyArray<string | null>): Promise<Array<DeviceKind | null>> {
    const sweptSessions = [...new Set(ids.filter((id): id is string => id !== null))];
    if (sweptSessions.length === 0) return ids.map(() => null);
    const rows = await db.select({ id: sessions.id, deviceId: sessions.deviceId, kind: devices.kind })
      .from(sessions)
      .leftJoin(devices, and(eq(devices.id, sessions.deviceId), eq(devices.accountId, ctx.accountId)))
      .where(and(eq(sessions.accountId, ctx.accountId), inArray(sessions.id, sweptSessions)));
    const kindOf = new Map(rows.map((r): [string, DeviceKind | null] => [
      r.id, r.deviceId === null ? "web" : r.kind !== null && PAIRED_DEVICE_KINDS.has(r.kind) ? r.kind as DeviceKind : null,
    ]));
    return ids.map((id) => (id === null ? null : kindOf.get(id) ?? null));
  }

  // ── Handing a session to the desktop app ────────────────────────────────────

  /**
   * Mint the ONE-USE code a desktop install exchanges for a session: the ceremony happens in the
   * browser, and the app receives a value worth nothing to anyone not holding it within two
   * minutes. It reuses `login_tokens` as a third `purpose` (`desktop_link`), mutually invisible
   * BY QUERY: a code shown on a page cannot be a first factor, a mailed token cannot become a
   * native session. The route carries `stepUp: true` — a live browser session must not grow
   * itself a rolling native credential. `challenge` is the optional commitment for URL-scheme
   * delivery: the app keeps a 32-byte verifier, sends `sha256(verifier)`; binding is decided at
   * MINT, never afterwards. Absent = the browser flow; malformed refuses.
   */
  async issueDesktopLink(
    ctx: ServiceContext,
    b: { challenge?: unknown } = {},
  ): Promise<{ code: string; expiresIn: number }> {
    const userId = this.requireUser(ctx);
    const now = ctx.now();
    const code = generateToken();

    // Absent and blank are the same thing — the unbound flow — and everything else must LOOK
    // like an S256 challenge or be refused. `trim()` before the test rather than inside it, so
    // that a value the page pasted with a stray newline is accepted rather than being reported
    // as a fault the person cannot see.
    const raw = typeof b?.challenge === "string" ? b.challenge.trim() : "";
    if (b?.challenge !== undefined && b?.challenge !== null && typeof b.challenge !== "string") {
      throw invalidDesktopChallenge();
    }
    if (raw.length > 0 && !DESKTOP_CHALLENGE_RE.test(raw)) throw invalidDesktopChallenge();
    const challengeHash = raw.length > 0 ? raw : null;

    // The account is read BEFORE the transaction, so the fence can be its first statement.
    const { accountId } = await this.loadUser(asTx(ctx), userId);
    // A mint SUPERSEDES: at most one desktop code per user, and it is a real bound. Security —
    // "show me another code" must kill the one on screen (most likely shown on a shared screen).
    // Growth — `login_tokens` has no reaper and this route has no throttle, so DELETE rather than
    // mark-consumed bounds the rows at one per user; nothing is lost, the history is in
    // `auth_events`. The OWNER row is locked, as {@link generateRecoveryCodes} does:
    // delete-then-insert is not a supersede under READ COMMITTED — two concurrent mints both
    // delete then both insert and BOTH codes survive; the lock serializes them, and the `users`
    // row is locked because a lock can only take rows that EXIST (a first mint has no token
    // row). A racing claim of the old code is correct in both orders: claim then delete, or
    // delete then `invalid_code`. {@link lockUserRow}, which every grant mint takes first and every
    // revoke before its first void: two mints, or a mint and a revoke, wait for each other whole.
    await this.inTransaction(ctx, async (txCtx) => {
      const db = asTx(txCtx);
      await lockUserRow(db, userId);
      // The minting session's factor time, carried for the claim.
      const meta = await desktopGrantMeta(db, ctx);
      await db.delete(loginTokens).where(and(
        eq(loginTokens.userId, userId),
        eq(loginTokens.purpose, DESKTOP_LINK_PURPOSE),
      ));
      await db.insert(loginTokens).values({
        userId, accountId: accountOfUser(userId),
        tokenHash: hashToken(code),
        methods: [],
        purpose: DESKTOP_LINK_PURPOSE,
        // NULL for the retype flow, the commitment for the deep-link flow. Stored as sent: this
        // is the PUBLIC half of a PKCE pair, so hashing it again would only mean the claim had
        // to hash twice, and sealing it would be a key version carried for a value the client
        // already published.
        challengeHash,
        oauthMeta: meta,
        expiresAt: new Date(now.getTime() + this.cfg.desktopLinkTtlMs),
      });
      // Recorded on the account's own audit trail, INSIDE the transaction: a code that exists
      // and an issue that was not written down is the pair a person reviewing "what happened to
      // my account" would be missing. A code minted here is the whole of the authority the claim
      // needs, and the claim's own `login` row lands later and from a different address — so
      // without this line the first sign of a second machine is the machine.
      await this.audit(db, await this.loadUser(db, userId), "desktop_link_issued", undefined, ctx);
      await holdLiveSession(db, txCtx);
    }, { fence: { accountId } });
    return { code, expiresIn: Math.floor(this.cfg.desktopLinkTtlMs / 1000) };
  }

  /**
   * Exchange a live handoff code for a native session — no session required; the code is the
   * credential. Single-use is the DATABASE's job: one `UPDATE … consumed_at IS NULL … RETURNING`
   * (`desktop-link.pg.test.ts` runs it concurrently). Every failure gets {@link
   * invalidDesktopCode}. A slot claim per IP bounds attempts; a blank IP is ADMITTED — the search
   * space is a 128-bit two-minute secret. `verifier` completes the mint's commitment, one more
   * conjunct of the SAME UPDATE. An absent verifier means `challenge_hash IS NULL`, never "no
   * condition"; a presented verifier requires an EXACT bound match — an unbound row admitted is
   * session fixation. A failed binding matches no row, so it does not burn the code. The burn and
   * the session it buys are ONE transaction, opened on the code's account ({@link voidPendingGrants}
   * says what a revoke running beside it then does).
   */
  async claimDesktopLink(
    ctx: ServiceContext, b: { code?: unknown; verifier?: unknown; kind?: unknown }, managed = false,
  ): Promise<{ tokens: OAuthTokens }> {
    const db = asTx(ctx);
    const now = ctx.now();
    const raw = typeof b?.code === "string" ? b.code.trim() : "";
    const verifier = typeof b?.verifier === "string" ? b.verifier.trim() : "";
    // WHAT the claimant says it is — {@link DESKTOP_CLAIM_KINDS}, and ABSENT means the legacy
    // `"macos"`: every shipped desktop claims without the field, and its rows keep reading
    // exactly as they always have. Refused BEFORE the ip slot and BEFORE the burn — a
    // malformed declaration is the caller's bug and must cost neither an attempt from its
    // connection's budget nor the single-use code the browser is still showing.
    let kind: DeviceKind = "macos";
    if (b?.kind !== undefined) {
      if (typeof b.kind !== "string" || !DESKTOP_CLAIM_KINDS.has(b.kind)) {
        throw invalidDeviceKind(DESKTOP_CLAIM_KINDS);
      }
      kind = b.kind as DeviceKind;
    }
    // The cheap refusals and the cross-account check come BEFORE the throttle, deliberately:
    // `reserveIpSlot` MUTATES, so a 409 raised after it charged the caller for a request that did
    // nothing, and with the window nearly full the advice "sign out and try again" met a 429. No
    // oracle opens: the peek matches an exact `generateToken()` hash, so a caller learns only
    // about a code it already holds, and the length bounds are string tests reaching neither the
    // database nor `sha256`. Bounded before `sha256` for `requirePassword`'s reason: an unbounded
    // anonymous body is free work, and a real code is nowhere near 512.
    if (raw.length === 0 || raw.length > 512) throw invalidDesktopCode();
    // Bounded for the same reason the code is, and BEFORE `hashToken` runs over it. A verifier
    // this long is not one this flow produces (32 bytes, base64url, 43 characters), so the bound
    // costs a real client nothing.
    if (verifier.length > 512) throw invalidDesktopCode();

    // ONE predicate either way — see the header. `presented` is never "no condition". The peek and
    // the burn below ask the same live code.
    const binding = verifier.length > 0
      ? eq(loginTokens.challengeHash, hashToken(verifier))
      : isNull(loginTokens.challengeHash);
    const digest = hashToken(raw);
    const liveCode = () => and(
      eq(loginTokens.tokenHash, digest),
      eq(loginTokens.purpose, DESKTOP_LINK_PURPOSE),
      isNull(loginTokens.consumedAt),
      gt(loginTokens.expiresAt, now),
      binding,
    );

    // THE OWNER AND ITS ACCOUNT, read BEFORE THE BURN: the transaction below opens on that account,
    // and the fence has to be its first statement. A lookup on the token hash. It also carries the
    // cross-account refusal, which cannot live at `establish`: by the time that runs the code is
    // spent, and a 409 would leave the claimant unable to retry after signing out. A row consumed
    // between this read and the burn still loses there, on `consumed_at IS NULL`.
    const [row] = await bridgeTx(keyedCredentialDb(ctx, digest))
      .select({ userId: loginTokens.userId, accountId: loginTokens.accountId })
      .from(loginTokens).where(liveCode()).limit(1);
    if (row?.accountId) refuseCrossAccountCredential(ctx, row.accountId);

    const ip = (ctx.ip ?? "").trim();
    if (ip.length > 0) {
      const claimed = await reserveIpSlot(db, this.keys, {
        namespace: "desktop_claim:ip",
        ip,
        now,
        max: this.cfg.maxDesktopClaimsPerWindow,
        windowMs: this.cfg.failureWindowMs,
      });
      if (!claimed) throw desktopClaimRateLimited();
    }
    // No live code: the burn's own answer, given after the slot as it always was.
    if (!row?.accountId || !row.userId) throw invalidDesktopCode();
    const accountId = row.accountId;
    const userId = row.userId;
    const owner = credentialContext(ctx, accountId);

    // THE BURN AND THE SESSION IT BUYS, ONE TRANSACTION. Committed apart, a revoke landing between
    // them found the code spent and no session yet, and the session written after it outlived the
    // revoke. An account erased under the claim answers what its code answers once it is gone.
    const claimed = await this.inTransaction(owner, async (txCtx) => {
      const tx = asTx(txCtx);
      const [row] = await tx.update(loginTokens)
        .set({ consumedAt: now })
        .where(liveCode())
        .returning({ userId: loginTokens.userId, oauthMeta: loginTokens.oauthMeta });
      if (!row || row.userId !== userId) throw invalidDesktopCode();

      const user = await this.loadUser(tx, userId);
      // The device row is labelled for the app — the claimant's declared kind, or legacy `"macos"`
      // when it said nothing — so `GET /devices` shows the machine and `DELETE /devices/:id` can
      // take it away; that revocation path is what makes the handoff safe to offer. `surface:
      // "native"` is PINNED, not derived, which makes the declaration privilege-free: every
      // admissible kind mints the identical credential, and the kind selects a device row's
      // spelling and nothing else. No `method`, so no `2fa_verified` row: no factor was asserted
      // HERE. Only self-hosted devices inherit the original factor time.
      const meta = readDesktopGrantMeta(row.oauthMeta);
      const established = await this.establish(txCtx, user, {
        kind, twofaAt: !managed && meta?.twofaAt ? new Date(meta.twofaAt) : null, surface: "native",
      });
      // The pair and nothing else, the shape `POST /auth/refresh`'s native branch answers with.
      // The claimant is a desktop install; a `user` object it does not read, and a `Set-Cookie`
      // that would turn a code displayed on a screen into a browser session, are both things
      // this route deliberately does not hand back. The route sets no cookies either.
      return { tokens: established.tokens! };
    }, { fence: { accountId, onErased: () => { throw invalidDesktopCode(); } } });
    // Every admissible kind of this claim makes the app's own device row: committed, and told.
    await ringDeviceMade(owner, accountId);
    return claimed;
  }

  // ── Signing a desktop in by confirming in the browser ───────────────────────

  /**
   * The desktop asks: one `desktop_approval` row, unbound, committed to the PKCE challenge whose
   * verifier stays in the desktop's engine. Public; the per-IP slot (shared with failed claims)
   * bounds it. The label is the desktop's own hostname made safe to show, the platform comes from
   * the kind's closed set, and the network is stored as a class, the address only as a keyed digest
   * for the read to compare. The id goes in the page's URL; it is worth nothing without a
   * signed-in browser's confirm AND the verifier.
   */
  async issueDesktopApproval(
    ctx: ServiceContext, b: { challenge?: unknown; kind?: unknown; label?: unknown; scope?: unknown; approvalCodes?: unknown; proofReturn?: unknown },
    launchOrigin?: string, managed = false,
  ): Promise<{ approvalId: string; expiresIn: number; launch?: string; deviceCode?: string; bindingCode?: string; returnsProof?: true }> {
    const db = asTx(ctx);
    const now = ctx.now();
    const challenge = typeof b?.challenge === "string" ? b.challenge.trim() : "";
    if (!DESKTOP_CHALLENGE_RE.test(challenge)) throw invalidDesktopChallenge();
    const kind = approvalKind(b?.kind);
    const calendarOnly = b?.scope === "calendar";
    if (b?.scope !== undefined && (!calendarOnly || !PHONE_APPROVAL_KINDS.has(kind))) {
      throw new ServiceError("validation_failed", 400, "only phone approvals can request calendar scope");
    }
    const proofReturn = b.proofReturn;
    if ((b.approvalCodes !== undefined && b.approvalCodes !== true) ||
        (proofReturn !== undefined && (!managed || b.approvalCodes !== true ||
          !proofDestination(proofReturn, PHONE_APPROVAL_KINDS.has(kind))))) {
      throw new ServiceError("validation_failed", 400, "Invalid approval capability.");
    }
    const label = approvalLabel(b?.label);
    const ip = (ctx.ip ?? "").trim();
    if (managed && !addressUnitOf(ip)) throw new ServiceError("approval_network", 403, "Cannot verify this network.");
    if (ip.length > 0) {
      const admitted = await reserveIpSlot(db, this.keys, {
        namespace: "desktop_approval:ip", ip, now,
        max: this.cfg.maxDesktopApprovalsPerWindow, windowMs: this.cfg.failureWindowMs,
      });
      if (!admitted) throw desktopClaimRateLimited();
    }
    const approvalId = randomUUID();
    const digest = hashToken(approvalId);
    const unit = addressUnitOf(ip);
    const deviceCode = managed && !proofReturn && b.approvalCodes === true ? String(randomInt(100000, 1000000)) : undefined;
    // Self-hosted phones need proof only if the browser turns out to be on another network.
    const bindingCode = !managed && unit && PHONE_APPROVAL_KINDS.has(kind) ? String(randomInt(100000, 1000000)) : undefined;
    const meta = {
      ...(proofReturn ? { proofReturn } : managed && !deviceCode ? { legacyApproval: true } : {}),
      ...(bindingCode ? { bindingHash: hashToken(approvalId + bindingCode) } : {}),
      ...(deviceCode ? { codeHash: hashToken(approvalId + deviceCode) } : {}),
      ...(unit !== "" ? { networkKey: this.keys.approvalNetwork(approvalId, unit) } : {}),
      ...(calendarOnly ? { scope: "calendar" } : {}),
    };
    const expiresAt = now.getTime() + this.cfg.desktopApprovalTtlMs;
    await bridgeTx(keyedCredentialDb(ctx, digest)).insert(loginTokens).values({
      id: approvalId,
      userId: null,
      tokenHash: digest,
      methods: [],
      purpose: DESKTOP_APPROVAL_PURPOSE,
      challengeHash: challenge,
      label,
      platform: APPROVAL_PLATFORM[kind] ?? "",
      ipClass: ipClassOf(ip),
      oauthMeta: unit === "" && !calendarOnly ? null : meta,
      expiresAt: new Date(expiresAt),
      createdAt: now,
    });
    const launch = launchOrigin !== undefined && PHONE_APPROVAL_KINDS.has(kind)
      ? `${expiresAt}.${this.keys.approvalLaunch(approvalId, launchOrigin, String(expiresAt))}`
      : undefined;
    return { approvalId, expiresIn: Math.floor(this.cfg.desktopApprovalTtlMs / 1000),
      ...(proofReturn ? { returnsProof: true as const } : {}),
      ...(bindingCode ? { bindingCode } : {}), ...(deviceCode ? { deviceCode } : {}), ...(launch ? { launch } : {}) };
  }

  /** A phone launch lets the page offer sign-in. Confirmation and claim still require their own proofs. */
  verifyApprovalLaunch(
    now: Date, approvalId: unknown, origin: string, launch: unknown,
  ): "valid" | "expired" | "invalid" {
    if (typeof approvalId !== "string" || !APPROVAL_ID_RE.test(approvalId) || typeof launch !== "string") return "invalid";
    const match = /^(\d{13})\.([0-9a-f]{32})$/.exec(launch);
    if (!match) return "invalid";
    const expected = this.keys.approvalLaunch(approvalId, origin, match[1]!);
    if (!timingSafeEqual(Buffer.from(match[2]!, "hex"), Buffer.from(expected, "hex"))) return "invalid";
    return Number(match[1]) <= now.getTime() ? "expired" : "valid";
  }

  /** The row for a validated approval id and purpose. */
  private async approvalRow(db: Tx, approvalId: string, lock = false) {
    const query = db.select().from(loginTokens)
      .where(and(eq(loginTokens.id, approvalId), eq(loginTokens.purpose, DESKTOP_APPROVAL_PURPOSE)))
      .limit(1);
    const [row] = await (lock ? dialect(db).forUpdate(query, { mode: "no key update" }) : query);
    return row ?? null;
  }

  /**
   * What the page shows before the press. Session-gated. A row bound to another user is 404
   * whatever its state; an unbound or own row answers its state's sentence, or the facts.
   * `network` says whether this reader is at the request's own address (over IPv6, its /64), by the
   * key the request kept, and is the only thing said about the reader's network: no address, class
   * or key goes back.
   */
  async readDesktopApproval(
    ctx: ServiceContext, approvalId: string, recover = false,
  ): Promise<{
    scope?: "calendar"; label: string; platform: string; requestedAt: string; ipClass: string; network: NetworkVerdict;
    expiresIn: number; approved: boolean; legacyApproval?: boolean; codeRequired?: boolean; browserCodeAvailable?: boolean;
    bindingRequired?: boolean; confirmedElsewhere?: boolean; browserCodePending?: boolean; browserCode?: string; totpProof?: string; proofReturn?: string;
  }> {
    const userId = this.requireUser(ctx);
    const now = ctx.now();
    if (!APPROVAL_ID_RE.test(approvalId)) throw approvalNotFound();
    const lookup = bridgeTx(keyedCredentialDb(ctx, hashToken(approvalId.toLowerCase())));
    const row = await this.approvalRow(lookup, approvalId);
    if (!row || (row.userId !== null && row.userId !== userId)) throw approvalNotFound();
    const refusal = approvalRefusal(row, now);
    if (refusal) throw refusal;
    const network = networkVerdict(
      row.ipClass, pendingNetworkKey(row.oauthMeta), ctx.ip, (unit) => this.keys.approvalNetwork(row.id, unit),
    );
    // Recovery is explicit and restricted to the original live session, even within one account.
    const proof = row.challengeHash?.split(":");
    const sameSession = ctx.sessionId && readDesktopGrantMeta(row.oauthMeta)?.sessionId === ctx.sessionId;
    const pending = row.approvedAt && sameSession && proof?.[0] === "browser" && proof[3];
    const code = pending && recover ? this.keys.approvalCode(row.id, ctx.sessionId!, proof[3]!) : undefined;
    // Only clients that can receive a return code can offer an authenticator instead.
    const totpProof = !row.approvedAt && ctx.sessionId && network !== "unknown" && approvalCodeHash(row.oauthMeta)
      && await this.hasActiveTotp(asTx(ctx), userId) ? this.keys.approvalTotp(row.id, ctx.sessionId) : undefined;
    return {
      ...(calendarApproval(row.oauthMeta) ? { scope: "calendar" as const } : {}),
      ...(pendingReturn(row.oauthMeta) ? { proofReturn: pendingReturn(row.oauthMeta) } : {}),
      ...(totpProof ? { totpProof } : {}),
      ...(row.approvedAt && !sameSession ? { confirmedElsewhere: true } : {}),
      ...(pending ? { browserCodePending: true } : {}),
      ...(code && hashToken(row.id + code) === proof?.[2] ? { browserCode: code } : {}),
      label: row.label, platform: row.platform, ipClass: row.ipClass, network,
      ...(legacyApproval(row.oauthMeta) ? { legacyApproval: true } : {}),
      ...(approvalCodeHash(row.oauthMeta) ? { codeRequired: true } : {}),
      ...(network === "different" && !row.approvedAt && bindingCodeHash(row.oauthMeta)
        ? { browserCodeAvailable: true, bindingRequired: true } : {}),
      requestedAt: row.createdAt.toISOString(),
      expiresIn: Math.max(0, Math.floor((row.expiresAt.getTime() - now.getTime()) / 1000)),
      approved: row.approvedAt !== null,
    };
  }

  /** Enforce the proof selected at issue time, even if the browser sends no code. */
  async confirmDesktopApproval(
    ctx: ServiceContext, approvalId: string, deviceCode?: unknown, managed = false, requestBrowserCode = false, bindingCode?: unknown,
    totp?: { code: unknown; proof: unknown },
  ): Promise<{ approved: true; browserCode?: string }> {
    const userId = this.requireUser(ctx);
    if (!APPROVAL_ID_RE.test(approvalId)) throw approvalNotFound();
    // The bind gives the row to this user, a row the erasure deletes: opened on the account row. A
    // confirm is a grant mint, so its user row comes first ({@link lockUserRow}).
    const result = await this.inTransaction(ctx, async (txCtx) => {
      const db = asTx(txCtx);
      await lockUserRow(db, userId);
      const meta = await desktopGrantMeta(db, ctx);
      await rebindTx(txCtx.db, { key: hashToken(approvalId.toLowerCase()) });
      const row = await this.approvalRow(db, approvalId, true);
      if (!row || (row.userId !== null && row.userId !== userId)) throw approvalNotFound();
      const refusal = approvalRefusal(row, txCtx.now());
      if (refusal) throw refusal;
      if (row.approvedAt) {
        if (readDesktopGrantMeta(row.oauthMeta)?.sessionId !== ctx.sessionId) throw approvalNotFound();
        return { approved: true as const };
      }
      const network = networkVerdict(row.ipClass, pendingNetworkKey(row.oauthMeta), ctx.ip,
        (unit) => this.keys.approvalNetwork(row.id, unit));
      const expected = requestBrowserCode ? bindingCodeHash(row.oauthMeta) : approvalCodeHash(row.oauthMeta);
      const legacy = managed && legacyApproval(row.oauthMeta);
      const automatic = pendingReturn(row.oauthMeta);
      if (managed && network === "unknown") {
        throw new ServiceError("approval_network", 403, "Cannot verify this network.");
      }
      if (automatic) {
        // The request chose both proofs. A press can neither opt out nor substitute a device code.
        if (!managed || !ctx.sessionId || totp || requestBrowserCode ||
            deviceCode !== undefined || bindingCode !== undefined) throw approvalNotFound();
      } else if (totp) {
        if (!managed || !expected || requestBrowserCode || deviceCode !== undefined
            || bindingCode !== undefined || !ctx.sessionId || typeof totp.proof !== "string"
            || !/^[0-9a-f]{32}$/.test(totp.proof)
            || !timingSafeEqual(Buffer.from(totp.proof), Buffer.from(this.keys.approvalTotp(row.id, ctx.sessionId)))) {
          throw approvalNotFound();
        }
        const user = await this.loadUser(db, userId);
        try {
          await this.consumeSignInTotp(db, user, txCtx, requireField(totp.code, "totpCode"));
        } catch (err) {
          // Commit the failed factor, its audit and any lock before answering.
          if (!(err instanceof ServiceError) || (err.code !== "credential_refused" && err.code !== "account_locked")) throw err;
          await recordApprovalMistake(db, row, txCtx.now());
          return err;
        }
        await this.audit(db, user, "2fa_verified", "totp", txCtx);
        await this.throttleReset(db, `user:${user.id}`);
        await this.throttleRefund(db, `${THROTTLE_PREFIX.factorDay}${user.id}`, this.factorDayPolicy());
      } else {
        if (requestBrowserCode !== (network === "different" && !legacy)
            || (legacy && deviceCode !== undefined)
            || (requestBrowserCode && (!expected || !ctx.sessionId || deviceCode !== undefined || bindingCode === undefined))
            || (!requestBrowserCode && bindingCode !== undefined)
            || (managed && !legacy && !approvalCodeHash(row.oauthMeta))) {
          throw new ServiceError("approval_network", 403, "Cannot verify this network.");
        }
        if (expected) {
          const supplied = requestBrowserCode ? bindingCode : deviceCode;
          const code = typeof supplied === "string" && /^\d{6}$/.test(supplied) ? supplied : "";
          const actual = hashToken(row.id + code);
          if (actual.length !== expected.length || !timingSafeEqual(Buffer.from(actual), Buffer.from(expected))) {
            await recordApprovalMistake(db, row, txCtx.now());
            return null;
          }
        }
      }
      let browserCode: string | undefined;
      let nonce: string | undefined;
      // A forwarded request must never be claimable on the verifier alone.
      if ((automatic || requestBrowserCode || totp) && ctx.sessionId) {
        do {
          nonce = randomUUID();
          browserCode = this.keys.approvalCode(row.id, ctx.sessionId, nonce);
        } while (hashToken(row.id + browserCode) === expected || browserCode === totp?.code);
      }
      const oauthMeta = { ...meta, ...(calendarApproval(row.oauthMeta) ? { scope: "calendar" } : {}) };
      const now = txCtx.now();
      const [bound] = await db.update(loginTokens)
        .set({
          userId, accountId: accountOfUser(userId), approvedAt: now, oauthMeta,
          // Bind both proofs together. A server predating this flow cannot spend it on the verifier alone.
          ...(browserCode ? { challengeHash: ["browser", row.challengeHash, hashToken(row.id + browserCode), nonce].join(":") } : {}),
        })
        .where(and(
          eq(loginTokens.id, approvalId),
          eq(loginTokens.purpose, DESKTOP_APPROVAL_PURPOSE),
          or(isNull(loginTokens.userId), eq(loginTokens.userId, userId)),
          isNull(loginTokens.approvedAt),
          isNull(loginTokens.consumedAt),
          isNull(loginTokens.revokedAt),
          gt(loginTokens.expiresAt, now),
        ))
        .returning({ id: loginTokens.id });
      if (!bound) {
        const refusal = approvalRefusal(row, now);
        if (refusal) throw refusal;
        return { approved: true as const };
      }
      await this.audit(db, await this.loadUser(db, userId), "desktop_approval_confirmed", undefined, txCtx);
      // A confirm is a grant: only while the session that pressed it is live ({@link holdLiveSession}).
      await holdLiveSession(db, txCtx);
      return { approved: true as const, ...(browserCode ? { browserCode } : {}) };
    }, { fence: { accountId: ctx.accountId } });
    // Refuse after commit so a failed check still spends its attempt.
    if (result instanceof ServiceError) throw result;
    if (!result) throw new ServiceError("approval_code", 403, "Check the code on your device.");
    return result;
  }

  /** "Not me": the request is dead for the desktop that made it, confirmed or not, until claimed. */
  async denyDesktopApproval(ctx: ServiceContext, approvalId: string): Promise<{ denied: true }> {
    const userId = this.requireUser(ctx);
    if (!APPROVAL_ID_RE.test(approvalId)) throw approvalNotFound();
    // Fenced for the confirm's reason: this bind gives the row to this user too.
    return this.inTransaction(ctx, async (txCtx) => {
      const db = asTx(txCtx);
      await rebindTx(txCtx.db, { key: hashToken(approvalId.toLowerCase()) });
      const row = await this.approvalRow(db, approvalId, true);
      if (!row || (row.userId !== null && row.userId !== userId)) throw approvalNotFound();
      const now = txCtx.now();
      const [killed] = await db.update(loginTokens)
        .set({ userId, accountId: accountOfUser(userId), revokedAt: now })
        .where(and(
          eq(loginTokens.id, approvalId),
          eq(loginTokens.purpose, DESKTOP_APPROVAL_PURPOSE),
          or(isNull(loginTokens.userId), eq(loginTokens.userId, userId)),
          isNull(loginTokens.consumedAt),
          isNull(loginTokens.revokedAt),
          gt(loginTokens.expiresAt, now),
        ))
        .returning({ id: loginTokens.id });
      if (!killed) {
        throw approvalRefusal(row, now) ?? approvalDenied();
      }
      await this.audit(db, await this.loadUser(db, userId), "desktop_approval_denied", undefined, txCtx);
      return { denied: true as const };
    }, { fence: { accountId: ctx.accountId } });
  }

  /**
   * The desktop polls with the verifier. Pending answers `{status: "pending"}` and costs nothing;
   * an unknown request or a wrong verifier costs an IP slot, and the fifth wrong verifier kills the
   * row. Approved: ONE guarded UPDATE is the burn (`approved_at IS NOT NULL` is the confirm, the
   * challenge the binding), then a device row named by the label and a native session, all in one
   * transaction. A managed device must complete its own step-up. Other hosts keep the
   * confirming session's original factor time, as a desktop link's claim does.
   */
  async claimDesktopApproval(
    ctx: ServiceContext, b: { approvalId?: unknown; verifier?: unknown; kind?: unknown; browserCode?: unknown }, managed = false,
  ): Promise<{ status: "pending"; retryAfterMs: number; browserCodeRequired?: true } | { tokens: OAuthTokens; scope?: "calendar" }> {
    const db = asTx(ctx);
    const now = ctx.now();
    const kind = approvalKind(b?.kind);
    const approvalId = typeof b?.approvalId === "string" ? b.approvalId.trim() : "";
    const verifier = typeof b?.verifier === "string" ? b.verifier.trim() : "";
    if (verifier.length === 0 || verifier.length > 512) throw approvalWrongVerifier();

    const chargeSlot = async (): Promise<void> => {
      const ip = (ctx.ip ?? "").trim();
      if (ip.length === 0) return;
      const admitted = await reserveIpSlot(db, this.keys, {
        namespace: "desktop_approval:ip", ip, now,
        max: this.cfg.maxDesktopApprovalsPerWindow, windowMs: this.cfg.failureWindowMs,
      });
      if (!admitted) throw desktopClaimRateLimited();
    };

    if (!APPROVAL_ID_RE.test(approvalId)) {
      await chargeSlot();
      throw approvalExpired();
    }
    const digest = hashToken(approvalId.toLowerCase());
    const lookup = bridgeTx(keyedCredentialDb(ctx, digest));
    const row = await this.approvalRow(lookup, approvalId);
    if (!row) {
      await chargeSlot();
      throw approvalExpired();
    }
    const accountId = row.accountId;
    const verifierHash = hashToken(verifier);
    const browserProof = row.challengeHash?.startsWith("browser:") ? row.challengeHash.split(":") : null;
    if ((browserProof ? browserProof[1] : row.challengeHash) !== verifierHash) {
      await chargeSlot();
      const owner = accountId === null ? null : credentialContext(ctx, accountId);
      const attemptDb = owner ? asTx(owner) : lookup;
      const [hit] = await attemptDb.update(loginTokens)
        .set({
          attempts: sql`${loginTokens.attempts} + 1`,
          revokedAt: sql`case when ${loginTokens.attempts} + 1 >= ${DESKTOP_APPROVAL_MAX_ATTEMPTS} then ${now.toISOString()}::timestamptz else ${loginTokens.revokedAt} end`,
        })
        .where(and(eq(loginTokens.id, row.id), isNull(loginTokens.revokedAt), isNull(loginTokens.consumedAt)))
        .returning({ attempts: loginTokens.attempts });
      if (hit && hit.attempts === DESKTOP_APPROVAL_MAX_ATTEMPTS) {
        if (owner && row.userId) {
          await this.audit(attemptDb, await this.loadUser(attemptDb, row.userId), "desktop_approval_refused", undefined, owner);
        } else if (!onServerPool(ctx.db)) {
          await this.audit(attemptDb, null, "desktop_approval_refused", undefined, ctx);
        } else {
          // An unconfirmed request has no account for the audit table.
          authLog.warn("desktop_approval_refused", { requestId: ctx.requestId });
        }
      }
      throw approvalWrongVerifier();
    }
    // A PHONE CLAIMS AS WHAT THE PAGE SHOWED: the platform the browser confirmed is the device row's. Desktop kinds keep
    // their shipped freedom (the label is all a desktop's kind selects).
    const phoneRow = row.platform === APPROVAL_PLATFORM["mobile-ios"] || row.platform === APPROVAL_PLATFORM["mobile-android"];
    if ((PHONE_APPROVAL_KINDS.has(kind) || phoneRow) && APPROVAL_PLATFORM[kind] !== row.platform) throw approvalWrongVerifier();
    // THE OWNER, read before the burn: the fence must be the transaction's first statement. A row no
    // browser has confirmed has no owner and cannot be spent, so it is answered from this read as the
    // burn would answer it, and the burn below is bound to the user the fence was taken for.
    if (row.userId === null || accountId === null) {
      const refusal = approvalRefusal(row, now);
      if (refusal) throw refusal;
      return { status: "pending" as const, retryAfterMs: DESKTOP_APPROVAL_POLL_MS };
    }
    // Before the burn, for `claimDesktopLink`'s reason: a claimant holding another account's
    // session must be refused while the approval can still be spent by the right desktop.
    refuseCrossAccountCredential(ctx, accountId);
    const owner = credentialContext(ctx, accountId);
    const userId = row.userId;

    // THE BURN DECIDES a confirmed row, and every other answer is read off the row after it missed:
    // pending, used, denied, expired (the same `approvalRefusal` the unconfirmed arm above asks). The
    // concurrent loser reads `approval_used`.
    const answer = await this.inTransaction(owner, async (txCtx) => {
      await rebindTx(txCtx.db, { key: digest });
      const tx = asTx(txCtx);
      // A guarded UPDATE can itself wait. Read the clock only once the account fence and
      // the approval row are held, and use that instant for the predicate and its stamp.
      const locked = await this.approvalRow(tx, approvalId, true);
      if (!locked) throw approvalExpired();
      const now = txCtx.now();
      if (browserProof) {
        const refusal = approvalRefusal(locked, now);
        if (refusal) throw refusal;
        const prompt = { status: "pending" as const, retryAfterMs: DESKTOP_APPROVAL_POLL_MS, browserCodeRequired: true as const };
        if (b.browserCode === undefined) return prompt;
        const expected = browserProof[2] ?? "";
        const code = typeof b.browserCode === "string" && /^\d{6}$/.test(b.browserCode) ? b.browserCode : "";
        const actual = hashToken(locked.id + code);
        if (actual.length !== expected.length || !timingSafeEqual(Buffer.from(actual), Buffer.from(expected))) {
          const expired = await recordApprovalMistake(tx, locked, now);
          return expired ? null : prompt;
        }
      }
      const [spent] = await tx.update(loginTokens)
        .set({ consumedAt: now })
        .where(and(
          eq(loginTokens.id, row.id),
          eq(loginTokens.purpose, DESKTOP_APPROVAL_PURPOSE),
          eq(loginTokens.challengeHash, row.challengeHash!),
          eq(loginTokens.userId, userId),
          isNotNull(loginTokens.approvedAt),
          isNull(loginTokens.consumedAt),
          isNull(loginTokens.revokedAt),
          gt(loginTokens.expiresAt, now),
        ))
        .returning({ label: loginTokens.label, oauthMeta: loginTokens.oauthMeta });
      if (!spent) {
        const refusal = approvalRefusal(locked, now);
        if (refusal) throw refusal;
        return { status: "pending" as const, retryAfterMs: DESKTOP_APPROVAL_POLL_MS };
      }
      const user = await this.loadUser(tx, userId);
      const [dev] = await tx.insert(devices).values({
        accountId: user.accountId, userId: user.id, kind,
        label: spent.label || (APPROVAL_DEVICE_LABELS[kind] ?? "ohmail for desktop"), ip: txCtx.ip ?? "",
      }).returning();
      const meta = readDesktopGrantMeta(spent.oauthMeta);
      const calendarOnly = calendarApproval(spent.oauthMeta);
      const established = await this.establish(txCtx, user, {
        kind, deviceId: dev!.id, twofaAt: !managed && meta?.twofaAt ? new Date(meta.twofaAt) : null, surface: "native", calendarOnly,
      });
      return { tokens: established.tokens!, ...(calendarOnly ? { scope: "calendar" as const } : {}) };
    }, { fence: { accountId } });
    // Commit the last failed attempt before reporting expiry.
    if (!answer) throw approvalExpired();
    // Only the answer that carries the pair made a device; a poll that still waits made none.
    if ("tokens" in answer) await ringDeviceMade(owner, accountId);
    return answer;
  }

  // ── WebAuthn (primary 2FA) ──────────────────────────────────────────────────

  async webauthnRegisterOptions(ctx: ServiceContext): Promise<{ options: unknown }> {
    const userId = this.requireUser(ctx);
    // Origin admission, before the FIRST DATABASE READ — the only thing ahead of it is
    // `requireUser`, an in-memory `ctx.userId` presence check. The REQUEST's origin is
    // matched against the allow-list HERE, so an unlisted origin learns at options time
    // (403 `origin_not_allowed`) and never reaches a session read, key material, or a
    // challenge row. Ordered ahead of `requireEnrollmentOrStepUp` (a session-table READ)
    // deliberately, and identically to `webauthnAssertOptions`.
    const origin = resolveCeremonyOrigin(this.cfg, ctx.origin);
    await this.requireEnrollmentOrStepUp(ctx);
    const db = asTx(ctx);
    const user = await this.loadUser(db, userId);
    const existing = await this.webauthnCreds(db, userId);
    const options = await buildRegistrationOptions(this.cfg, user, existing);
    await this.openChallenge(db, ctx, {
      userId, challenge: options.challenge, type: "registration", origin,
    });
    return { options };
  }

  /**
   * Verify a passkey registration. `session` is present ONLY when the caller was an
   * enrollment-scoped session: enrolling the first factor EXCHANGES it for a full
   * one (see {@link exchangeEnrollmentSession}). `o.client` is the transport the
   * request arrived on, used to label the device the exchanged session registers.
   */
  async webauthnRegisterVerify(
    ctx: ServiceContext, b: { credential: any; label: string },
    o: { client?: "web" | "macos" } = {},
  ): Promise<{ credentialId: string; twofaEnrolled: TwofaEnrolled; session?: SessionEstablished }> {
    const userId = this.requireUser(ctx);
    await this.requireEnrollmentOrStepUp(ctx);
    // The challenge is consumed and the signature verified BEFORE the transaction
    // opens: single-use must survive a rolled-back enrollment (burning it on a failed
    // verify is the safe direction), and the crypto touches no rows.
    const ch = await this.consumeChallenge(asTx(ctx), ctx, { userId, accountId: ctx.accountId, type: "registration" });
    // `expectedOrigin` is the STORED origin, so a passkey created on one allow-listed
    // origin cannot land through a ceremony opened on another even
    // though both are allow-listed. A verification failure is a 401, not the 500 the
    // raw `@simplewebauthn` throw used to produce on the enrollment surface.
    let reg;
    try {
      reg = await verifyRegistration(this.cfg, b.credential, ch.challenge, ch.origin);
    } catch {
      throw credentialRefused("passkey registration verification failed");
    }

    // ONE transaction for "the factor lands ⇄ the enrollment session is retired".
    // Autocommitting them separately left a window in which the passkey existed and
    // the password-only session was still live (or vice versa).
    const enrolled = await this.inTransaction(ctx, async (tctx) => {
      const db = asTx(tctx);
      await lockUserRow(db, userId);
      const enrollment = await this.holdCredentialSession(tctx, userId, true);
      const [row] = await db.insert(webauthnCredentials).values({
        userId, accountId: accountOfUser(userId), credentialId: reg.credentialId, publicKey: reg.publicKey,
        counter: reg.counter, transports: reg.transports, label: passkeyLabel(b.label),
        deviceType: reg.deviceType, backedUp: reg.backedUp,
      }).returning();
      const twofaEnrolled = await this.twofaEnrolled(db, userId);
      const session = enrollment ? await this.exchangeEnrollmentSession(tctx, userId, "webauthn", o.client) : undefined;
      return { credentialId: row!.id, twofaEnrolled, ...(session ? { session } : {}) };
    }, { fence: { accountId: ctx.accountId } });
    // A desktop's enrollment exchanged its session for a full one, which made the app's device row.
    if (enrolled.session !== undefined && mintsNamedDevice(o.client ?? "web")) await ringDeviceMade(ctx, ctx.accountId);
    return enrolled;
  }

  /** The passkeys of the person asking, oldest first: what tells them apart, never the key or its id. */
  async passkeys(ctx: ServiceContext): Promise<{ items: PasskeyDTO[] }> {
    const userId = this.requireUser(ctx);
    const rows = await asTx(ctx).select({
      id: webauthnCredentials.id, label: webauthnCredentials.label,
      createdAt: webauthnCredentials.createdAt, lastUsedAt: webauthnCredentials.lastUsedAt,
    }).from(webauthnCredentials).where(eq(webauthnCredentials.userId, userId))
      .orderBy(asc(webauthnCredentials.createdAt), asc(webauthnCredentials.id));
    return { items: rows.map((r) => ({
      id: r.id, label: r.label, createdAt: r.createdAt.toISOString(), lastUsedAt: r.lastUsedAt?.toISOString() ?? null,
    })) };
  }

  /** A name is a word for its person and opens nothing, so it asks for no fresh factor. */
  async passkeyRename(ctx: ServiceContext, b: { id: string; label?: unknown }): Promise<void> {
    const userId = this.requireUser(ctx);
    const id = requirePasskeyId(b.id);
    const label = passkeyLabel(b.label);
    if (label === "") throw new ServiceError("validation_failed", 400, "label is required");
    await this.inTransaction(ctx, async (txCtx) => {
      const renamed = await asTx(txCtx).update(webauthnCredentials).set({ label })
        .where(and(eq(webauthnCredentials.id, id), eq(webauthnCredentials.userId, userId)))
        .returning({ id: webauthnCredentials.id });
      if (renamed.length === 0) throw new ServiceError("not_found", 404, "passkey not found");
    }, { fence: { accountId: ctx.accountId } });
  }

  /**
   * Remove one passkey, under {@link totpRemove}'s rule: a fresh factor, one transaction, and every other session of the
   * person goes with it. The last factor stays: another passkey or an active authenticator has to remain, counted under
   * the user's lock, so of two removals at once one is refused. Recovery codes are a way back in, not a factor.
   */
  async passkeyRemove(ctx: ServiceContext, b: { id: string }): Promise<void> {
    const userId = this.requireUser(ctx);
    const id = requirePasskeyId(b.id);
    await this.requireStepUp(ctx);
    await this.inTransaction(ctx, async (txCtx) => {
      const db = asTx(txCtx);
      await lockUserRow(db, userId);
      await this.holdCredentialSession(txCtx, userId);
      const held = await db.select({ id: webauthnCredentials.id }).from(webauthnCredentials)
        .where(eq(webauthnCredentials.userId, userId));
      if (!held.some((row) => row.id === id)) throw new ServiceError("not_found", 404, "passkey not found");
      if (held.length < 2 && !await this.hasActiveTotp(db, userId)) {
        throw new ServiceError("unprocessable", 422, "cannot remove the last 2FA method");
      }
      await db.delete(webauthnCredentials)
        .where(and(eq(webauthnCredentials.id, id), eq(webauthnCredentials.userId, userId)));
      await this.revokeOtherSessions(txCtx, userId);
    }, { fence: { accountId: ctx.accountId, onErased: () => undefined } });
  }

  async webauthnAssertOptions(ctx: ServiceContext, b: { loginToken: string }): Promise<{ options: unknown }> {
    requireField(b.loginToken, "loginToken");
    const origin = resolveCeremonyOrigin(this.cfg, ctx.origin);
    const lt = await this.peekLoginToken(ctx, b.loginToken);
    refuseCrossAccountCredential(ctx, lt.accountId);
    const owner = credentialContext(ctx, lt.accountId);
    const db = asTx(owner);
    const allow = await this.webauthnCreds(db, lt.userId);
    const options = await buildAuthenticationOptions(this.cfg, allow);
    await this.openChallenge(db, owner, {
      loginTokenId: lt.id, challenge: options.challenge, type: "authentication", origin,
    });
    return { options };
  }

  async webauthnAssertVerify(
    ctx: ServiceContext, b: { loginToken: string; credential: any },
  ): Promise<SessionEstablished> {
    requireField(b.loginToken, "loginToken");
    if (b.credential == null) throw new ServiceError("validation_failed", 400, "credential is required");
    const lt = await this.peekLoginToken(ctx, b.loginToken);
    // A conflicting session is refused before any factor or login token is spent.
    refuseCrossAccountCredential(ctx, lt.accountId);
    const owner = credentialContext(ctx, lt.accountId);
    const db = asTx(owner);
    const user = await this.loadUser(db, lt.userId);
    // RESERVED, not read — see {@link throttleReserve}. `peekLoginToken` deliberately does not
    // consume, so one live login token can be presented arbitrarily many times at once; with a
    // pure read in front of the verify the second factor had the same concurrency bound the
    // password did, which for a second factor means the whole 2FA gate.
    // THE DAY CAP, first, so a locked day refuses before the 15-minute counter moves. Pre-session
    // verifies only: a live session's step-up keeps `user:` alone (a password holder cannot lock it).
    await this.throttleReserve(db, `${THROTTLE_PREFIX.factorDay}${user.id}`, this.factorDayPolicy());
    await this.throttleReserve(db, `user:${user.id}`);

    const challenge = challengeOfAssertion(b.credential);
    if (!challenge || challenge.length > BINDING_KEY_MAX || !/^[A-Za-z0-9_-]+$/.test(challenge)) {
      await this.twofaFail(db, user, ctx, true);
      throw credentialRefused("two-factor verification failed");
    }
    const ch = await this.consumeChallenge(bridgeTx(keyedCredentialDb(ctx, challenge)), ctx, {
      loginTokenId: lt.id, challenge, type: "authentication",
    });
    const credId = b.credential?.id as string | undefined;
    const stored = (await this.webauthnCreds(db, user.id)).find((c) => c.credentialId === credId);
    if (!stored) {
      await this.twofaFail(db, user, ctx, true);
      throw credentialRefused("unknown credential");
    }

    let result;
    try {
      // @simplewebauthn REJECTS a regressed signature counter (clone detection).
      result = await verifyAssertion(this.cfg, b.credential, ch.challenge, stored, ch.origin);
    } catch {
      await this.twofaFail(db, user, ctx, true);
      throw credentialRefused("two-factor verification failed");
    }

    await db.update(webauthnCredentials)
      .set({ counter: result.newCounter, lastUsedAt: ctx.now() })
      .where(eq(webauthnCredentials.credentialId, stored.credentialId));
    // The first step's burn, the session and the day counter's refund, one transaction
    // ({@link firstStepFence}): a refund that fails takes the session back with it. A WebAuthn
    // assertion just succeeded, here. `now` is the factor's real time.
    return this.inTransaction(owner, async (txCtx) => {
      await this.consumeLoginToken(asTx(txCtx), lt.id, txCtx.now());
      const est = await this.establish(txCtx, user, { method: "webauthn", kind: "web", twofaAt: ctx.now() });
      await this.throttleRefund(asTx(txCtx), `${THROTTLE_PREFIX.factorDay}${user.id}`, this.factorDayPolicy());
      return est;
    }, { fence: firstStepFence(user.accountId) });
  }

  // ── TOTP (fallback 2FA) ─────────────────────────────────────────────────────

  /**
   * Begin a TOTP enrollment. Returns the shared secret and the `otpauth://` provisioning URI
   * — and NOT a QR image; see the note at the foot of `totp.ts` for what used to be here and
   * why a server-rendered one was both a lie and the wrong layer.
   *
   * Over an ACTIVATED row this is a replacement (cloud 0046): it writes the pending trio and never
   * the live pair, so the authenticator in use keeps working until {@link totpActivate} promotes
   * the new one. A second press overwrites the trio. The row is locked so the two cannot interleave.
   */
  async totpEnroll(ctx: ServiceContext): Promise<{ secret: string; otpauthUrl: string }> {
    const userId = this.requireUser(ctx);
    await this.requireEnrollmentOrStepUp(ctx);
    const user = await this.loadUser(asTx(ctx), userId);
    const secret = newTotpSecret();
    const { ciphertext, keyVersion } = await this.deps.keyProvider.encrypt(secret);

    await this.inTransaction(ctx, async (tctx) => {
      const db = asTx(tctx);
      await lockUserRow(db, userId);
      await this.holdCredentialSession(tctx, userId, true);
      const row = (await db.select({ activated: totpSecrets.activated }).from(totpSecrets)
        .where(eq(totpSecrets.userId, userId)).limit(1).for("update"))[0];
      if (row?.activated) {
        await db.update(totpSecrets)
          .set({
            pendingSecretEnc: ciphertext, pendingKeyVersion: keyVersion,
            pendingStartedAt: tctx.now(), updatedAt: tctx.now(),
          })
          .where(eq(totpSecrets.userId, userId));
        return;
      }
      await db.delete(totpSecrets).where(and(eq(totpSecrets.userId, userId), eq(totpSecrets.activated, false)));
      await db.insert(totpSecrets).values({ userId, accountId: user.accountId, secretEnc: ciphertext, keyVersion, activated: false });
    }, { fence: { accountId: user.accountId } });

    const otpauthUrl = totpUri({ issuer: this.cfg.totpIssuer, label: user.email, secret });
    return { secret, otpauthUrl };
  }

  /** Activate a pending TOTP secret. `session` semantics as in {@link webauthnRegisterVerify}. */
  async totpActivate(
    ctx: ServiceContext, b: { code: string }, o: { client?: "web" | "macos" } = {},
  ): Promise<{ twofaEnrolled: TwofaEnrolled; session?: SessionEstablished }> {
    const userId = this.requireUser(ctx);
    requireField(b.code, "code");
    await this.requireEnrollmentOrStepUp(ctx);
    // ONE transaction: activation, the single-use `lastConsumedStep` advance and the
    // enrollment-session exchange are the same privilege change. `FOR UPDATE` on the
    // secret row also serializes two concurrent activations of the same secret.
    const activated = await this.inTransaction(ctx, async (tctx) => {
      const db = asTx(tctx);
      await lockUserRow(db, userId);
      const enrollment = await this.holdCredentialSession(tctx, userId, true);
      const row = (await db.select().from(totpSecrets)
        .where(eq(totpSecrets.userId, userId)).limit(1).for("update"))[0];
      if (!row) throw noTotpEnrollment();
      if (row.activated) return this.promotePendingTotp(tctx, row, b.code);
      const secret = await this.deps.keyProvider.decrypt(row.secretEnc, row.keyVersion);
      const v = verifyTotp({ secret, token: b.code, now: tctx.now(), window: this.cfg.totpWindow, afterStep: numOrNull(row.lastConsumedStep) });
      if (!v.valid) throw new ServiceError("unprocessable", 422, "invalid TOTP code");
      await db.update(totpSecrets)
        .set({ activated: true, lastConsumedStep: BigInt(v.timeStep!), updatedAt: tctx.now() })
        .where(eq(totpSecrets.userId, userId));
      const twofaEnrolled = await this.twofaEnrolled(db, userId);
      const session = enrollment ? await this.exchangeEnrollmentSession(tctx, userId, "totp", o.client) : undefined;
      return { twofaEnrolled, ...(session ? { session } : {}) };
    }, { fence: { accountId: ctx.accountId } });
    // As for a passkey: a desktop's enrollment exchange made the app's device row.
    if ("session" in activated && activated.session !== undefined && mintsNamedDevice(o.client ?? "web")) {
      await ringDeviceMade(ctx, ctx.accountId);
    }
    return activated;
  }

  /**
   * Promote a replacement onto an activated row, under the caller's `FOR UPDATE`. A FULL, fresh
   * session only. The code is verified against the PENDING secret alone, so a code from the
   * authenticator in use never answers ok here; the step guard is the row's, because a step is
   * time and not secret. The write re-states the ciphertext it verified, so a pending superseded
   * in between promotes nothing. Stale, absent and superseded answer the same sentence.
   */
  private async promotePendingTotp(
    tctx: ServiceContext, row: typeof totpSecrets.$inferSelect, code: string,
  ): Promise<{ twofaEnrolled: TwofaEnrolled }> {
    const db = asTx(tctx);
    const pending = row.pendingSecretEnc;
    const pendingVersion = row.pendingKeyVersion;
    const startedAt = row.pendingStartedAt;
    if (pending === null || pendingVersion === null || startedAt === null
      || tctx.now().getTime() - startedAt.getTime() > this.cfg.totpPendingTtlMs) {
      throw noTotpEnrollment();
    }
    const secret = await this.deps.keyProvider.decrypt(pending, pendingVersion);
    const v = verifyTotp({ secret, token: code, now: tctx.now(), window: this.cfg.totpWindow, afterStep: numOrNull(row.lastConsumedStep) });
    if (!v.valid) throw new ServiceError("unprocessable", 422, "invalid TOTP code");
    const promoted = await db.update(totpSecrets)
      .set({
        secretEnc: pending, keyVersion: pendingVersion,
        pendingSecretEnc: null, pendingKeyVersion: null, pendingStartedAt: null,
        lastConsumedStep: BigInt(v.timeStep!), updatedAt: tctx.now(),
      })
      .where(and(eq(totpSecrets.userId, row.userId), eq(totpSecrets.pendingSecretEnc, pending)))
      .returning({ id: totpSecrets.id });
    if (promoted.length === 0) throw noTotpEnrollment();
    return { twofaEnrolled: await this.twofaEnrolled(db, row.userId) };
  }

  /** Browser sign-in and device approval spend the same attempts and the same timestep. */
  private async consumeSignInTotp(
    db: Tx, user: typeof users.$inferSelect, ctx: ServiceContext, code: string,
  ): Promise<void> {
    // RESERVED, not read: six digits behind a pure-read gate is a code an attacker can spray as
    // wide as their connection count. See {@link throttleReserve}.
    // Check the day cap first. Both kinds of sign-in share these counters.
    await this.throttleReserve(db, `${THROTTLE_PREFIX.factorDay}${user.id}`, this.factorDayPolicy());
    await this.throttleReserve(db, `user:${user.id}`);

    const row = (await db.select().from(totpSecrets)
      .where(and(eq(totpSecrets.userId, user.id), eq(totpSecrets.activated, true))).limit(1))[0];
    if (!row) {
      await this.twofaFail(db, user, ctx, true);
      throw credentialRefused("two-factor verification failed");
    }
    const secret = await this.deps.keyProvider.decrypt(row.secretEnc, row.keyVersion);
    // Single-use per timestep: reject any token whose step ≤ the last consumed one.
    const v = verifyTotp({ secret, token: code, now: ctx.now(), window: this.cfg.totpWindow, afterStep: numOrNull(row.lastConsumedStep) });
    if (!v.valid) {
      await this.twofaRefused(db, user, ctx, this.replayedTotp(secret, code, ctx.now()), true);
      throw credentialRefused("two-factor verification failed");
    }
    // ADVANCE THE STEP CONDITIONALLY — this is what makes "single-use per timestep"
    // true rather than merely intended. `verifyTotp` was given `afterStep` from a row this
    // call READ; an unconditional write means two submissions of the same six digits within
    // the same 30-second window both read the old step, both verify, and both establish a
    // session. `totpActivate` already got this right by holding `FOR UPDATE` inside a
    // transaction; the verify path is not in one, so the predicate has to do the work.
    const advanced = await db.update(totpSecrets)
      .set({ lastConsumedStep: BigInt(v.timeStep!), updatedAt: ctx.now() })
      .where(and(
        eq(totpSecrets.userId, user.id),
        eq(totpSecrets.activated, true),
        or(
          isNull(totpSecrets.lastConsumedStep),
          lessThan(totpSecrets.lastConsumedStep, BigInt(v.timeStep!)),
        ),
      ))
      .returning({ id: totpSecrets.id });
    if (advanced.length === 0) {
      // Somebody else consumed this timestep between our read and our write. Identical
      // answer to a wrong code — the caller must not learn that their code was right — but
      // it is a REPLAY by construction (the code verified; only the step was spent), so it
      // is not counted toward the lockout. See {@link twofaRefused}.
      await this.twofaRefused(db, user, ctx, true, true);
      throw credentialRefused("two-factor verification failed");
    }
  }

  /**
   * `b.kind` — the caller's own declaration, {@link DESKTOP_DECLARED_KINDS} or absent, for one
   * client: the desktop's cloud-door password sign-in, which used to mint a DEVICELESS session,
   * invisible to staleness attribution. A present declaration makes `establish` auto-mint a
   * device row of that kind. NO PRIVILEGE rides on it: the admissible kinds all derive the COOKIE
   * lifetime surface, so a declared sign-in gets the same window, scope and factor stamp — the
   * only delta is `device_id`. `GET /devices` names it, `DELETE /devices/:id` can aim at it, the
   * staleness alarm watches it. Refused BEFORE the throttle reserve and token peek: a malformed
   * declaration burns nothing.
   */
  async totpVerify(
    ctx: ServiceContext, b: { loginToken: string; code: string; kind?: unknown },
  ): Promise<SessionEstablished> {
    requireField(b.loginToken, "loginToken");
    requireField(b.code, "code");
    let kind: DeviceKind = "web";
    if (b.kind !== undefined) {
      if (typeof b.kind !== "string" || !DESKTOP_DECLARED_KINDS.has(b.kind)) {
        throw invalidDeviceKind(DESKTOP_DECLARED_KINDS);
      }
      kind = b.kind as DeviceKind;
    }
    const lt = await this.peekLoginToken(ctx, b.loginToken);
    // A conflicting session is refused before any factor or login token is spent.
    refuseCrossAccountCredential(ctx, lt.accountId);
    const owner = credentialContext(ctx, lt.accountId);
    const db = asTx(owner);
    const user = await this.loadUser(db, lt.userId);
    await this.consumeSignInTotp(db, user, ctx, b.code);
    // The first step's burn, the session and the day counter's refund, one transaction
    // ({@link firstStepFence}). A TOTP code was just verified, here. `now` is the factor's real
    // time. `kind` is the caller's declaration or `"web"` — either way it derives the cookie window
    // (see the header), so the declaration reaches the device row and nothing else.
    const verified = await this.inTransaction(owner, async (txCtx) => {
      await this.consumeLoginToken(asTx(txCtx), lt.id, txCtx.now());
      const est = await this.establish(txCtx, user, { method: "totp", kind, twofaAt: ctx.now() });
      await this.throttleRefund(asTx(txCtx), `${THROTTLE_PREFIX.factorDay}${user.id}`, this.factorDayPolicy());
      return est;
    }, { fence: firstStepFence(user.accountId) });
    // A desktop that declared itself got a device row of its own; a browser's sign-in made none.
    if (mintsNamedDevice(kind)) await ringDeviceMade(owner, user.accountId);
    return verified;
  }

  // ONE TRANSACTION: factor removal is a compromise ceremony, so it takes the credential-change
  // rule — every other session of this user goes with the factor, the caller's own stays. Without
  // it a removed authenticator left every session it had minted live AND renewable; with it split
  // across two transactions, a failed revoke would leave the secret gone and those sessions alive,
  // which is the half the person actually asked for.
  async totpRemove(ctx: ServiceContext): Promise<void> {
    const userId = this.requireUser(ctx);
    await this.requireStepUp(ctx);
    await this.inTransaction(ctx, async (txCtx) => {
      const db = asTx(txCtx);
      await lockUserRow(db, userId);
      await this.holdCredentialSession(txCtx, userId);
      // "Cannot remove the last factor": TOTP may only go if a WebAuthn factor
      // remains (recovery codes are a break-glass fallback, not a standalone factor).
      const remainingWebauthn = (await this.webauthnCreds(db, userId)).length;
      if (remainingWebauthn < 1) {
        throw new ServiceError("unprocessable", 422, "cannot remove the last 2FA method");
      }
      await db.delete(totpSecrets).where(eq(totpSecrets.userId, userId));
      await this.revokeOtherSessions(txCtx, userId);
    }, { fence: { accountId: ctx.accountId, onErased: () => undefined } });
  }

  /**
   * Change the password: the current one, a second factor inside the step-up window, and the
   * sign-up rule for the new one. The current password is checked on `login`'s keys and lockout,
   * and a wrong one answers `credential_refused` so no client renews and sends it again. The new
   * hash replaces the one just verified by a compare-and-set, so of two overlapping changes one
   * wins and the other is told. Then everything that could still mint a session is voided
   * ({@link voidPendingGrants}), and the credential-change rule: every OTHER session family goes,
   * with its wake registrations; the caller's session stays as it is.
   */
  async changePassword(
    ctx: ServiceContext, b: { currentPassword?: unknown; newPassword?: unknown },
  ): Promise<{ revoked: number }> {
    const userId = this.requireUser(ctx);
    await this.requireStepUp(ctx);
    // Refused before any throttle write: a malformed request burns no attempt. The current one
    // takes `login`'s rule, the maximum only, so a password older than the minimum still counts.
    const next = requirePassword(requireField(b.newPassword, "newPassword"));
    const current = requireField(b.currentPassword, "currentPassword");
    if ([...current].length > PASSWORD_MAX_LENGTH) {
      throw new ServiceError("validation_failed", 400, `currentPassword must be at most ${PASSWORD_MAX_LENGTH} characters`);
    }
    if (next === current) {
      throw new ServiceError("validation_failed", 400, "the new password must differ from the current one");
    }

    const db = asTx(ctx);
    const user = await this.loadUser(db, userId);
    // `login`'s password keys, reserved before the verify: this client's bucket, and the address
    // ceiling for a client that never signed in here. Never `user:<id>`, the second factor's.
    const { pwKey, ceilingKey, hA, hC } = this.passwordKeys(user.email, ctx);
    const known = hC !== null && await this.isKnownClient(db, hA, hC);
    await this.reservePasswordKeys(db, { pwKey, ceilingKey, hA }, known, async () => user);
    const cred = (await db.select().from(credentials).where(eq(credentials.userId, user.id)).limit(1))[0];
    const verified = await this.deps.passwordHasher.verify(
      current, cred?.passwordHash ?? await decoyHashFor(this.deps.passwordHasher));
    if (!verified || !cred) {
      if (pwKey) await this.throttleLock(db, pwKey);
      if (!known) await this.throttleLock(db, ceilingKey, this.ceilingPolicy());
      await this.audit(db, user, "password_change_refused", "password", ctx);
      throw credentialRefused("current password is incorrect");
    }
    if (pwKey) await this.throttleRefund(db, pwKey);
    if (!known) await this.throttleRefund(db, ceilingKey, this.ceilingPolicy());

    // Hashed before the transaction: scrypt must not hold row locks.
    const nextHash = await this.deps.passwordHasher.hash(next);
    const changed = await this.inTransaction<{ revoked: number; at: Date } | null>(ctx, async (txCtx) => {
      const tx = asTx(txCtx);
      await lockUserRow(tx, user.id);
      if (!await this.passwordStillMatches(tx, user.id, cred.passwordHash)) {
        throw new ServiceError("conflict", 409, "the password was changed by another request");
      }
      await this.holdCredentialSession(txCtx, user.id);
      const now = txCtx.now();
      await tx.update(credentials)
        .set({ passwordHash: nextHash, algo: "scrypt", updatedAt: now })
        .where(eq(credentials.userId, user.id));
      // The revoke voids the pending grants around its claim and prunes the revoked families' wake
      // registrations ({@link revokeClaimedSessions}).
      const { revoked } = await this.revokeOtherSessions(txCtx, user.id);
      await this.audit(tx, user, "password_changed", "password", txCtx);
      return { revoked, at: now };
    }, { fence: { accountId: ctx.accountId, onErased: () => null } });
    if (changed === null) return { revoked: 0 };
    await this.sendPasswordChangedNotice(ctx, user, changed.at);
    return { revoked: changed.revoked };
  }

  private async sendPasswordChangedNotice(ctx: ServiceContext, who: { id: string; email: string }, at: Date): Promise<void> {
    const mail = this.deps.mail;
    if (!mail) return;
    try {
      const [settings] = await asTx(ctx).select({ locale: accountSettings.locale }).from(accountSettings)
        .where(eq(accountSettings.accountId, ctx.accountId)).limit(1);
      const told = await mail.sendSecurityNotice(ctx, { to: who.email, kind: "password_changed", at, locale: mailLocaleOf(settings?.locale) });
      // Over the address's hourly allowance: owed, and sent by the drain once there is room again.
      if (told.status !== "skipped" || told.reason !== "rate_limited") return;
      // Under the account's fence: a deletion that finished meanwhile must not find its ids written again.
      await this.inTransaction(ctx, (txCtx) =>
        this.noteNotice(asTx(txCtx), passwordNoticeKey(who.id, at), { id: who.id, accountId: ctx.accountId }),
      { fence: { accountId: ctx.accountId, onErased: () => undefined } });
    } catch {
      // The committed password change still succeeds when its notice cannot be sent.
      return;
    }
  }

  // Step-up re-verification — the inline ceremony behind a stale 5-minute window. `withStepUp`
  // refuses a stale `last_twofa_at` with 403; before these methods the only refresh was a full
  // sign-out/sign-in, a dead end for every step-up-gated verb after five minutes. These are the
  // sign-in second factor re-run against the caller's own session: same verify, same single-use
  // guards, same throttle key and lockout — a spent code cannot replay here, and spraying codes
  // locks the same counter. The stamp is a GUARDED update ({@link stampStepUp}): `revoked_at IS
  // NULL AND scope = 'full'` re-checked in the write, `RETURNING` inspected, 401 on zero rows —
  // an enrollment session can never re-stamp itself. No new cookie surface: `{ok: true}` and
  // nothing else. A paired device's bearer (minted `twofaAt: null`) MAY earn standing here by
  // asserting a real factor — the designed door.

  /** Re-verify TOTP against the caller's own session and re-stamp its step-up clock. */
  async stepUpTotp(ctx: ServiceContext, b: { code: string }): Promise<{ ok: true }> {
    const userId = this.requireUser(ctx);
    requireField(b.code, "code");
    if (!ctx.sessionId) throw new ServiceError("unauthorized", 401, "no active session");
    const db = asTx(ctx);
    const user = await this.loadUser(db, userId);
    // RESERVED, not read — the sign-in verify's exact argument: six digits behind a pure-read
    // gate is a code an attacker can spray as wide as their connection count.
    await this.throttleReserve(db, `user:${user.id}`);

    const row = (await db.select().from(totpSecrets)
      .where(and(eq(totpSecrets.userId, user.id), eq(totpSecrets.activated, true))).limit(1))[0];
    if (!row) {
      await this.twofaFail(db, user, ctx);
      throw credentialRefused("two-factor verification failed");
    }
    const secret = await this.deps.keyProvider.decrypt(row.secretEnc, row.keyVersion);
    const v = verifyTotp({ secret, token: b.code, now: ctx.now(), window: this.cfg.totpWindow, afterStep: numOrNull(row.lastConsumedStep) });
    if (!v.valid) {
      await this.twofaRefused(db, user, ctx, this.replayedTotp(secret, b.code, ctx.now()));
      throw credentialRefused("two-factor verification failed");
    }
    // The conditional advance, INCLUDING the fail-on-zero-rows arm — `totpVerify`'s exact
    // shape, and the property it buys here is cross-door: a code consumed at sign-in (or at a
    // concurrent step-up) advanced the SAME row, so this write matches nothing and the replay
    // is refused with the wrong-code sentence.
    const advanced = await db.update(totpSecrets)
      .set({ lastConsumedStep: BigInt(v.timeStep!), updatedAt: ctx.now() })
      .where(and(
        eq(totpSecrets.userId, user.id),
        eq(totpSecrets.activated, true),
        or(
          isNull(totpSecrets.lastConsumedStep),
          lessThan(totpSecrets.lastConsumedStep, BigInt(v.timeStep!)),
        ),
      ))
      .returning({ id: totpSecrets.id });
    if (advanced.length === 0) {
      // A replay by construction — the code verified, the step was already spent. Same
      // sentence, no lockout slot burned. See {@link twofaRefused}.
      await this.twofaRefused(db, user, ctx, true);
      throw credentialRefused("two-factor verification failed");
    }
    // A TOTP code was just verified, here, by the holder of THIS session.
    return this.stampStepUp(ctx, db, user, "totp");
  }

  /**
   * Open a WebAuthn assertion for step-up. The challenge row is bound to the USER
   * (`userId` set, `loginTokenId` NULL) — the exact inverse of a sign-in assertion row
   * (`loginTokenId` set, `userId` NULL), so neither ceremony's consume predicate can ever
   * select the other's challenge: `consumeChallenge` ANDs the key it is given, and a NULL
   * column matches no equality. Origin admission runs before the first database read,
   * `webauthnAssertOptions`'s ordering exactly.
   */
  async stepUpWebauthnOptions(ctx: ServiceContext): Promise<{ options: unknown }> {
    const userId = this.requireUser(ctx);
    if (!ctx.sessionId) throw new ServiceError("unauthorized", 401, "no active session");
    const db = asTx(ctx);
    const origin = resolveCeremonyOrigin(this.cfg, ctx.origin);
    const allow = await this.webauthnCreds(db, userId);
    if (allow.length === 0) {
      throw new ServiceError("unprocessable", 422, "no passkey enrolled");
    }
    const options = await buildAuthenticationOptions(this.cfg, allow);
    await this.openChallenge(db, ctx, {
      userId, challenge: options.challenge, type: "authentication", origin,
    });
    return { options };
  }

  /** Verify the step-up assertion and re-stamp the caller's session. */
  async stepUpWebauthnVerify(ctx: ServiceContext, b: { credential: any }): Promise<{ ok: true }> {
    const userId = this.requireUser(ctx);
    if (!ctx.sessionId) throw new ServiceError("unauthorized", 401, "no active session");
    if (b.credential == null) throw new ServiceError("validation_failed", 400, "credential is required");
    const db = asTx(ctx);
    const user = await this.loadUser(db, userId);
    await this.throttleReserve(db, `user:${user.id}`);

    // The claim binds to the challenge THIS assertion was signed over — read from the
    // credential's own clientDataJSON — never merely "the user's newest". A user-only lookup let
    // two overlapping ceremonies burn each other: the older tab's legitimate assertion was
    // matched against the newer tab's challenge, failed, counted toward the SHARED lockout, and
    // consumed the newer row — repeatable into a factor lockout by anyone holding any session of
    // the account. The extracted value is only a row SELECTOR: `verifyAssertion` still checks the
    // signed clientDataJSON against the claimed row's challenge and origin. `userId` stays in the
    // predicate NON-optionally — a call passing neither key would select ANY newest challenge.
    const submitted = challengeOfAssertion(b.credential);
    if (!submitted) {
      await this.twofaFail(db, user, ctx);
      throw credentialRefused("two-factor verification failed");
    }
    // A claim that finds no row — a selector naming no open ceremony, an expired row, an
    // origin mismatch — is a FAILED FACTOR at this door and is finalized as one
    // (`twofaFail`: the `2fa_failed` audit and the lockout upgrade at the threshold).
    // The verification pass caught the escape: `consumeChallenge`'s own throw used to leave
    // the reserved attempt unfinalized, so the max-th bad assertion answered 401 with no
    // lock, and waiting out the failure window could skip the lockout entirely. The refusal
    // is re-spoken in the wrong-code sentence — the caller must not learn WHICH part failed.
    let ch;
    try {
      ch = await this.consumeChallenge(db, ctx, {
        userId: user.id, accountId: user.accountId, type: "authentication", challenge: submitted,
      });
    } catch {
      await this.twofaFail(db, user, ctx);
      throw credentialRefused("two-factor verification failed");
    }
    const credId = b.credential?.id as string | undefined;
    const stored = (await this.webauthnCreds(db, user.id)).find((c) => c.credentialId === credId);
    if (!stored) {
      await this.twofaFail(db, user, ctx);
      throw credentialRefused("unknown credential");
    }
    let result;
    try {
      result = await verifyAssertion(this.cfg, b.credential, ch.challenge, stored, ch.origin);
    } catch {
      await this.twofaFail(db, user, ctx);
      throw credentialRefused("two-factor verification failed");
    }
    await db.update(webauthnCredentials)
      .set({ counter: result.newCounter, lastUsedAt: ctx.now() })
      .where(eq(webauthnCredentials.credentialId, stored.credentialId));
    // A WebAuthn assertion just succeeded, here, by the holder of THIS session.
    return this.stampStepUp(ctx, db, user, "webauthn");
  }

  /**
   * Spend one recovery code against the caller's own session and re-stamp its step-up clock — the
   * way back for somebody whose authenticator is gone. The sign-in recovery door's match and burn,
   * the step-up doors' throttle (`user:` only) and stamp. The burn and the stamp are one
   * transaction: a stamp refused (a revoked or enrollment session) leaves the code unspent.
   */
  async stepUpRecoveryCode(ctx: ServiceContext, b: { code: string }): Promise<{ ok: true; remainingCodes: number }> {
    const userId = this.requireUser(ctx);
    requireField(b.code, "code");
    if (!ctx.sessionId) throw new ServiceError("unauthorized", 401, "no active session");
    const db = asTx(ctx);
    const user = await this.loadUser(db, userId);
    await this.throttleReserve(db, `user:${user.id}`);
    const match = await this.matchRecoveryCode(db, user.id, b.code);
    if (match === null) {
      await this.twofaFail(db, user, ctx);
      throw credentialRefused("two-factor verification failed");
    }
    try {
      const remainingCodes = await this.inTransaction(ctx, async (txCtx) => {
        const remaining = await this.burnRecoveryCode(txCtx, user, match);
        await this.stampStepUp(txCtx, asTx(txCtx), user, "recovery_code");
        return remaining;
      }, { fence: { accountId: user.accountId } });
      return { ok: true, remainingCodes };
    } catch (e) {
      if (!(e instanceof RecoveryCodeAlreadySpent)) throw e;
      await this.twofaFail(db, user, ctx);
      throw credentialRefused("two-factor verification failed");
    }
  }

  /**
   * The one writer of a step-up RE-stamp (the mint-time writer is `establish`'s `twofaAt`).
   * Guarded in the statement itself for live full or calendar sessions and judged by
   * `RETURNING`: zero rows is a refusal, never a success over an unstamped session. Reached
   * only from a factor verify that has already succeeded in this same call.
   */
  private async stampStepUp(
    ctx: ServiceContext, db: Tx, user: typeof users.$inferSelect, method: "totp" | "webauthn" | "recovery_code",
  ): Promise<{ ok: true }> {
    const now = ctx.now();
    const stamped = await db.update(sessions)
      .set({ lastTwofaAt: now, lastSeenAt: now })
      .where(and(
        eq(sessions.id, ctx.sessionId!),
        eq(sessions.userId, user.id),
        isNull(sessions.revokedAt),
        or(eq(sessions.scope, "full"), eq(sessions.scope, "calendar")),
      ))
      .returning({ id: sessions.id });
    if (stamped.length === 0) {
      throw new ServiceError("unauthorized", 401, "no active session");
    }
    await this.audit(db, user, "2fa_verified", method, ctx);
    // A step-up is not a sign-in: it clears the second-factor counter and leaves the password keys.
    await this.throttleReset(db, `user:${user.id}`);
    return { ok: true };
  }

  // ── Recovery codes ──────────────────────────────────────────────────────────

  /**
   * Mint a fresh batch of ten break-glass codes and retire every earlier one. A bare delete +
   * insert auto-committed separately: two overlapping regenerations both delete then both insert
   * and BOTH batches survive — ten retired codes stay live second factors. A transaction alone
   * does not fix that under READ COMMITTED; the `FOR UPDATE` on the OWNER ROW is the mechanism,
   * and the transaction only makes the lock outlive its statement. The `users` row is the lock,
   * not the code rows: `FOR UPDATE` can only lock rows that EXIST, and a first mint has no code
   * rows. Still only half: {@link recoveryVerify} honours the NEWEST batch only, so a
   * pre-existing surplus pair cannot both be valid either.
   */
  async generateRecoveryCodes(ctx: ServiceContext, { ifMissing = false }: { ifMissing?: boolean } = {}): Promise<RecoveryCodesResp> {
    const userId = this.requireUser(ctx);
    await this.requireStepUp(ctx);
    const codes: string[] = [];
    const batchId = randomUUID();
    await this.inTransaction(ctx, async (txCtx) => {
      const db = asTx(txCtx);
      // Serializes regeneration per user. See the note above for why it is this row.
      await lockUserRow(db, userId);
      await this.holdCredentialSession(txCtx, userId);
      if (ifMissing && (await this.unusedRecoveryBatch(db, userId)) !== undefined) {
        throw new ServiceError("recovery_codes_exist", 409, "this account already has unused recovery codes");
      }
      // Regenerating invalidates the prior set.
      await db.delete(recoveryCodes).where(eq(recoveryCodes.userId, userId));
      const values = [] as Array<Omit<typeof recoveryCodes.$inferInsert, "accountId">>;
      for (let i = 0; i < 10; i++) {
        const code = `${rand4()}-${rand4()}-${rand4()}`;
        codes.push(code);
        values.push({ userId, codeHash: hashToken(code), batchId });
      }
      await db.insert(recoveryCodes).values(values.map((v) => ({ ...v, accountId: accountOfUser(userId) })));
    }, { fence: { accountId: ctx.accountId } });
    return { codes, generation: batchId, generatedAt: ctx.now().toISOString() };
  }

  /**
   * The batch a user's recovery codes must belong to: the newest one they own. `batch_id` was
   * WRITTEN by every regeneration and READ by nothing, so "regenerating invalidates the prior
   * set" rested entirely on a delete having worked. Now only the most recently created batch is
   * honoured, so a surplus batch left by a race, a partial failure or a hand-run statement is
   * inert rather than a live second factor. Ordered by `created_at` then `batch_id`: ten rows of
   * one batch can share a timestamp, and two batches in one millisecond must still resolve to
   * exactly ONE answer for every caller.
   */
  private liveRecoveryBatch(db: Tx, userId: string) {
    return db.select({ batchId: recoveryCodes.batchId })
      .from(recoveryCodes)
      .where(eq(recoveryCodes.userId, userId))
      .orderBy(desc(recoveryCodes.createdAt), desc(recoveryCodes.batchId))
      .limit(1);
  }

  private async unusedRecoveryBatch(db: Tx, userId: string) {
    const [row] = await db.select({ batchId: recoveryCodes.batchId, remaining: count() }).from(recoveryCodes)
      .where(and(
        eq(recoveryCodes.userId, userId),
        eq(recoveryCodes.batchId, this.liveRecoveryBatch(db, userId)),
        isNull(recoveryCodes.usedAt),
      ))
      .groupBy(recoveryCodes.batchId);
    return row;
  }

  /**
   * The unused code `code` names in the user's LIVE batch, or `null` — refused alike whether no
   * codes were ever generated or this one is wrong or spent, so the caller cannot tell which. Scoped
   * to the live batch: matching on user + hash + unused alone honoured every batch the table held,
   * which is what made a raced regeneration leave the superseded sheet working.
   */
  private async matchRecoveryCode(
    db: Tx, userId: string, code: string,
  ): Promise<{ codeId: string; batchId: string } | null> {
    const [row] = await db.select({ codeId: recoveryCodes.id, batchId: recoveryCodes.batchId }).from(recoveryCodes)
      .where(and(
        eq(recoveryCodes.userId, userId),
        eq(recoveryCodes.batchId, this.liveRecoveryBatch(db, userId)),
        eq(recoveryCodes.codeHash, hashToken(code.trim())),
        isNull(recoveryCodes.usedAt),
      ))
      .limit(1);
    return row ?? null;
  }

  /**
   * Burn a matched code, write it down, and count what its batch has left — for the caller's
   * transaction, which decides what the code buys. Single-use, and the `used_at IS NULL` predicate
   * is what makes it so: without it two presentations of one code race to the same row and both
   * are honoured. These are the break-glass credentials a user keeps on paper.
   */
  private async burnRecoveryCode(
    ctx: ServiceContext, user: typeof users.$inferSelect, o: { codeId: string; batchId: string },
  ): Promise<number> {
    const db = asTx(ctx);
    const burned = await db.update(recoveryCodes)
      .set({ usedAt: ctx.now() })
      .where(and(eq(recoveryCodes.id, o.codeId), isNull(recoveryCodes.usedAt)))
      .returning({ id: recoveryCodes.id });
    if (burned.length === 0) throw new RecoveryCodeAlreadySpent();
    await this.audit(db, user, "recovery_used", "recovery_code", ctx);
    // The SAME batch scope the match used: the number shown counts codes that would be accepted.
    return (await db.select({ id: recoveryCodes.id }).from(recoveryCodes)
      .where(and(
        eq(recoveryCodes.userId, user.id),
        eq(recoveryCodes.batchId, o.batchId),
        isNull(recoveryCodes.usedAt),
      ))).length;
  }

  async recoveryVerify(
    ctx: ServiceContext, b: { loginToken: string; code: string },
  ): Promise<SessionEstablished & { remainingCodes: number }> {
    requireField(b.loginToken, "loginToken");
    requireField(b.code, "code");
    const lt = await this.peekLoginToken(ctx, b.loginToken);
    // A conflicting session is refused before any factor or login token is spent.
    refuseCrossAccountCredential(ctx, lt.accountId);
    const owner = credentialContext(ctx, lt.accountId);
    const db = asTx(owner);
    const user = await this.loadUser(db, lt.userId);
    // RESERVED, not read — {@link throttleReserve}.
    // THE DAY CAP, first, so a locked day refuses before the 15-minute counter moves. Pre-session
    // verifies only: a live session's step-up keeps `user:` alone (a password holder cannot lock it).
    await this.throttleReserve(db, `${THROTTLE_PREFIX.factorDay}${user.id}`, this.factorDayPolicy());
    await this.throttleReserve(db, `user:${user.id}`);

    const match = await this.matchRecoveryCode(db, user.id, b.code);
    if (match === null) {
      await this.twofaFail(db, user, ctx, true);
      throw credentialRefused("two-factor verification failed");
    }
    // ONE TRANSACTION, and that single call is the whole fix. The burn used to autocommit and
    // the session to follow in a commit of its own, so an outage between the two spent a
    // person's LAST recovery code and left them no session — nothing left to try, ever. A
    // one-shot credential is bought by its outcome: either everything below commits or the
    // code is exactly as it was found. The `used_at IS NULL` race guard is unchanged.
    let spent: { est: SessionEstablished; remaining: number };
    try {
      spent = await this.inTransaction(owner, (txCtx) =>
        this.spendRecoveryCode(txCtx, user, { ...match, loginTokenId: lt.id }),
      { fence: { accountId: user.accountId } });
    } catch (e) {
      // The counted failure has to SURVIVE, so it is written out here rather than inside a
      // transaction that has just rolled back.
      if (!(e instanceof RecoveryCodeAlreadySpent)) throw e;
      await this.twofaFail(db, user, ctx, true);
      throw credentialRefused("two-factor verification failed");
    }
    return { ...spent.est, remainingCodes: spent.remaining };
  }

  /**
   * The spend — burn, login token, audit, session — as one body, so the transaction boundary in
   * {@link recoveryVerify} is a single call. Nothing in here may land without the rest: the
   * session is what the code bought, and a code spent without one is a person locked out for
   * good. Losers unwind rather than return, which buys a second thing: `consumeLoginToken`'s
   * 401 now rolls the burn back too, so the loser of that race keeps their code.
   */
  private async spendRecoveryCode(
    ctx: ServiceContext, user: typeof users.$inferSelect,
    o: { codeId: string; loginTokenId: string; batchId: string },
  ): Promise<{ est: SessionEstablished; remaining: number }> {
    const db = asTx(ctx);
    const remaining = await this.burnRecoveryCode(ctx, user, o);
    await this.consumeLoginToken(db, o.loginTokenId, ctx.now());
    // A recovery code was just burned, here — a real second factor. `now` is its real time.
    const est = await this.establish(ctx, user, { method: "recovery_code", kind: "web", twofaAt: ctx.now() });
    // Inside the spend: a refund that fails takes the session and the burn back with it.
    await this.throttleRefund(db, `${THROTTLE_PREFIX.factorDay}${user.id}`, this.factorDayPolicy());
    return { est, remaining };
  }

  // ── Native OAuth2 (Authorization-Code + PKCE) ───────────────────────────────

  /**
   * OPEN the native authorization — and mint nothing anybody can spend.
   *
   * This used to BE the ceremony: a GET carrying whatever session cookie the browser sent came in,
   * a code went out to the client's `redirect_uri`, and a link somebody else composed therefore
   * authorized as the person who clicked it. So the arms are split: this one validates and writes
   * the request down, {@link approveAuthorize} behind the session's CSRF token is the only thing
   * that mints, and the browser gets a REQUEST HANDLE only its own session can confirm. The gate
   * stays on the ROUTE (`stepUp: true`); the session row is read to carry `last_twofa_at` forward.
   */
  async authorize(ctx: ServiceContext, q: AuthorizeQuery): Promise<{ request: string; expiresIn: number }> {
    const userId = this.requireUser(ctx);
    this.validateAuthorizeQuery(q);
    const now = ctx.now();
    const handle = generateToken();
    // The account is read BEFORE the transaction, so the fence can be its first statement.
    const { accountId } = await this.loadUser(asTx(ctx), userId);

    // A mint SUPERSEDES, exactly as {@link issueDesktopLink} does and for its reasons: at most one
    // open authorization request per user, so a second link clicked cannot leave a first one
    // confirmable behind it, and `login_tokens` — which has no reaper — stays bounded by users
    // rather than by clicks. The OWNER row is locked because delete-then-insert is not a
    // supersede under READ COMMITTED, and the `users` row is what is certain to exist: {@link
    // lockUserRow}, for {@link issueDesktopLink}'s reason.
    await this.inTransaction(ctx, async (txCtx) => {
      const db = asTx(txCtx);
      await lockUserRow(db, userId);
      // The authorizing session's REAL factor time, read here because this is the only point where
      // the browser session and the native one are both in scope. NULL resolves to a session that
      // cannot clear step-up, which is the closed side.
      const authorizing = ctx.sessionId
        ? (await db.select({ lastTwofaAt: sessions.lastTwofaAt }).from(sessions)
            .where(eq(sessions.id, ctx.sessionId)).limit(1))[0]
        : undefined;
      await db.delete(loginTokens).where(and(
        eq(loginTokens.userId, userId),
        eq(loginTokens.purpose, OAUTH_AUTHORIZE_PURPOSE),
      ));
      await db.insert(loginTokens).values({
        userId, accountId: accountOfUser(userId),
        tokenHash: hashToken(handle),
        methods: [],
        purpose: OAUTH_AUTHORIZE_PURPOSE,
        // THE WHOLE REQUEST, server-side, so the confirmation mints what the page showed rather
        // than what a body says. Nothing here is a secret: `code_challenge` is the public half of
        // a PKCE pair and the rest is the client's own query. `sessionId` is the binding — the
        // session that opened this is the only one that may close it.
        oauthMeta: {
          clientId: q.client_id,
          redirectUri: q.redirect_uri,
          codeChallenge: q.code_challenge,
          scope: q.scope ?? "full",
          state: q.state,
          sessionId: ctx.sessionId ?? null,
          twofaAt: authorizing?.lastTwofaAt ? authorizing.lastTwofaAt.toISOString() : null,
        },
        expiresAt: new Date(now.getTime() + this.cfg.oauthAuthorizeRequestTtlMs),
      });
      await holdLiveSession(db, txCtx);
    }, { fence: { accountId } });
    return { request: handle, expiresIn: Math.floor(this.cfg.oauthAuthorizeRequestTtlMs / 1000) };
  }

  /**
   * What the confirmation page is about to authorize — a READ, and the absence of a write is the
   * property: the page renders on load, and a consuming read would spend the request before
   * anybody pressed anything. Bound twice over, to the user and to the opening session, so a
   * handle that reached another tab shows nothing; the address comes back MASKED, because a page
   * whose job is to say which account this is does not need to reprint the whole of it.
   */
  async readAuthorizeRequest(
    ctx: ServiceContext, handle: unknown,
  ): Promise<{ clientId: string; redirectUri: string; scope: string; address: string; expiresIn: number }> {
    const userId = this.requireUser(ctx);
    const db = asTx(ctx);
    const row = await this.peekAuthorizeRequest(db, ctx, userId, handle);
    if (!row) throw invalidAuthorizeRequest();
    const user = await this.loadUser(db, userId);
    return {
      clientId: row.meta.clientId,
      redirectUri: row.meta.redirectUri,
      scope: row.meta.scope,
      address: maskAddress(user.email),
      expiresIn: Math.max(0, Math.floor((row.expiresAt.getTime() - ctx.now().getTime()) / 1000)),
    };
  }

  /**
   * CONFIRM, and mint. The single-use is the DATABASE's — one `UPDATE … consumed_at IS NULL …
   * RETURNING`, the same statement shape every other ceremony here burns its credential with, so
   * two presses of one button produce one code and not two. Every parameter comes off the STORED
   * row and none off the body: the caller names which request it is confirming and nothing else,
   * which is what makes "the page showed this and that is what was authorized" true rather than
   * hoped for. The route carries the session, the CSRF token and `stepUp` — this is the gesture
   * that used to be a GET.
   */
  async approveAuthorize(ctx: ServiceContext, b: { request?: unknown }): Promise<{ redirect: string }> {
    const userId = this.requireUser(ctx);
    const now = ctx.now();
    const handle = typeof b?.request === "string" ? b.request.trim() : "";
    // Bounded before `hashToken` runs over it, for `claimDesktopLink`'s reason: an unbounded body
    // is free work, and a real handle is nowhere near 512.
    if (handle.length === 0 || handle.length > 512) throw invalidAuthorizeRequest();

    const rawCode = generateToken();
    // ONE TRANSACTION, the burn, the code and the confirming session's hold: a code is minted only
    // while that session is live ({@link holdLiveSession}), its user row taken first as every grant
    // mint takes it ({@link lockUserRow}). A refusal of the binding RETURNS, so its burn commits.
    const meta = await this.inTransaction(ctx, async (txCtx) => {
      const db = asTx(txCtx);
      await lockUserRow(db, userId);
      const [row] = await db.update(loginTokens)
        .set({ consumedAt: now })
        .where(and(
          eq(loginTokens.tokenHash, hashToken(handle)),
          eq(loginTokens.purpose, OAUTH_AUTHORIZE_PURPOSE),
          eq(loginTokens.userId, userId),
          isNull(loginTokens.consumedAt),
          gt(loginTokens.expiresAt, now),
        ))
        .returning({ oauthMeta: loginTokens.oauthMeta });
      if (!row) return null;
      const stored = readAuthorizeMeta(row.oauthMeta);
      // THE SESSION BINDING, checked after the burn on purpose: a handle presented by the wrong
      // session is spent rather than left for a further attempt, and the caller learns only that
      // this request is over. A request that recorded NO session is refused rather than admitted
      // — "nobody in particular opened this" and "this session opened it" are different states,
      // and only the second is a binding. The route makes the first unreachable (`stepUp` reads a
      // session row), so this is the arm that keeps it that way if a caller ever appears.
      if (!stored || stored.sessionId === null || stored.sessionId !== (ctx.sessionId ?? null)) return null;
      await db.insert(oauthAuthCodes).values({
        userId, accountId: accountOfUser(userId), clientId: stored.clientId, codeHash: hashToken(rawCode),
        codeChallenge: stored.codeChallenge, codeChallengeMethod: "S256",
        redirectUri: stored.redirectUri, scope: stored.scope,
        twofaAt: stored.twofaAt === null ? null : new Date(stored.twofaAt),
        expiresAt: new Date(now.getTime() + this.cfg.oauthCodeTtlMs),
      });
      await holdLiveSession(db, txCtx);
      return stored;
    }, { fence: { accountId: ctx.accountId } });
    if (!meta) throw invalidAuthorizeRequest();
    const sep = meta.redirectUri.includes("?") ? "&" : "?";
    return {
      redirect: `${meta.redirectUri}${sep}code=${encodeURIComponent(rawCode)}&state=${encodeURIComponent(meta.state)}`,
    };
  }

  /** An open request, read without spending it. Both bindings, so one caller states them once. */
  private async peekAuthorizeRequest(
    db: Tx, ctx: ServiceContext, userId: string, handle: unknown,
  ): Promise<{ meta: AuthorizeRequestMeta; expiresAt: Date } | null> {
    const raw = typeof handle === "string" ? handle.trim() : "";
    if (raw.length === 0 || raw.length > 512) return null;
    const [row] = await db.select({ oauthMeta: loginTokens.oauthMeta, expiresAt: loginTokens.expiresAt })
      .from(loginTokens)
      .where(and(
        eq(loginTokens.tokenHash, hashToken(raw)),
        eq(loginTokens.purpose, OAUTH_AUTHORIZE_PURPOSE),
        eq(loginTokens.userId, userId),
        isNull(loginTokens.consumedAt),
        gt(loginTokens.expiresAt, ctx.now()),
      )).limit(1);
    if (!row) return null;
    const meta = readAuthorizeMeta(row.oauthMeta);
    if (!meta) return null;
    // Both bindings, and an unbound request is not one — see `approveAuthorize`.
    if (meta.sessionId === null || meta.sessionId !== (ctx.sessionId ?? null)) return null;
    return { meta, expiresAt: row.expiresAt };
  }

  /** Everything the two arms agree a request must look like, said once. */
  private validateAuthorizeQuery(q: AuthorizeQuery): void {
    const client = this.cfg.oauthClients[q.client_id];
    if (!client || !client.redirectUris.includes(q.redirect_uri)) {
      throw new ServiceError("invalid_grant", 400, "unknown client or redirect_uri");
    }
    if (q.code_challenge_method !== "S256" || !q.code_challenge) {
      throw new ServiceError("validation_failed", 400, "PKCE S256 code_challenge required");
    }
    /**
     * The two opaque values are bounded, and neither was. `client_id` and `redirect_uri` are
     * checked by EQUALITY against a registered value, so their size costs one comparison; these
     * two are not: `code_challenge` is STORED on the code row, and RFC 7636 §4.2 makes an S256
     * challenge the base64url of a SHA-256 digest — exactly 43 characters, so anything else can
     * never verify; `state` is ECHOED into the redirect's `Location` header — unbounded, it is a
     * caller-chosen header value the proxy answers 431/502 for. RFC 6749 sets no maximum; {@link
     * OAUTH_STATE_MAX_CHARS} is the practical one every URL shares.
     */
    if (!/^[A-Za-z0-9_-]{43}$/.test(q.code_challenge)) {
      throw new ServiceError(
        "validation_failed", 400,
        "code_challenge must be the base64url SHA-256 digest an S256 challenge is",
      );
    }
    if (q.state.length > OAUTH_STATE_MAX_CHARS) {
      throw new ServiceError(
        "validation_failed", 400,
        `state is ${q.state.length} characters; the limit is ${OAUTH_STATE_MAX_CHARS}`,
      );
    }
  }

  async token(ctx: ServiceContext, b: TokenBodyAuthCode | TokenBodyRefresh, managed = false): Promise<OAuthTokens> {
    requireField(b.grant_type, "grant_type");
    if (b.grant_type === "refresh_token") {
      // STRICT, never grace: the OAuth `refresh_token` grant is a native/public client rotating
      // its own token serially over the wire, not a shared browser cookie jar. It has no
      // concurrent-tab race, so a re-presented consumed token is theft and revokes the family.
      //
      // `"native"` is the LIFETIME surface and is the opposite kind of statement: this grant is
      // the desktop app renewing itself, so it rolls the long window. The two arguments disagree
      // in strictness on purpose — see `refresh` and `SessionSurface`.
      return this.rotateRefresh(ctx, requireField(b.refresh_token, "refresh_token"), false, "native");
    }
    if (b.grant_type !== "authorization_code") {
      throw new ServiceError("unsupported_grant_type", 400, "unsupported grant_type");
    }
    requireField(b.code, "code");
    requireField(b.redirect_uri, "redirect_uri");
    requireField(b.client_id, "client_id");
    requireField(b.code_verifier, "code_verifier");
    const digest = hashToken(b.code);
    const [row] = await bridgeTx(keyedCredentialDb(ctx, digest)).select().from(oauthAuthCodes)
      .where(eq(oauthAuthCodes.codeHash, digest)).limit(1);
    // A SECOND PRESENTATION OF A REAL CODE, which is what RFC 6749 §4.1.2 asks two answers to and
    // only got one of. Refusing is not enough: these codes travel through a redirect URI, so a code
    // arriving twice is the signal somebody other than the client read it — and what the first
    // presentation bought is held by a party we cannot name. It is withdrawn. The family IS the
    // code row's id, so the revocation reaches exactly what this code minted.
    //
    // Judged BEFORE PKCE on purpose: a replay that cannot produce the verifier is still a replay,
    // and waiting for a correct one would mean the case this defends against never triggers it.
    if (row?.consumedAt) {
      const db = asTx(credentialContext(ctx, row.accountId));
      const revoked = await this.revokeFamily(db, row.id, ctx.now());
      await this.pruneWakeRegistrations(db, [row.id]);
      // The counts leave by the ERROR, which is the only seam this layer has to a logger: what the
      // client is told is the ordinary `invalid_grant`, and the route writes the one line. The
      // code is not a field on it and must not be — a log is read by more people than a database
      // is, and a code in one is a code in a ticket.
      throw new OAuthCodeReplayed(row.clientId, revoked.sessions, revoked.refreshTokens);
    }
    if (!row || row.expiresAt.getTime() <= ctx.now().getTime()) {
      throw new ServiceError("invalid_grant", 400, "invalid or expired authorization code");
    }
    // Bound to client_id + redirect_uri.
    if (row.clientId !== b.client_id || row.redirectUri !== b.redirect_uri) {
      throw new ServiceError("invalid_grant", 400, "client_id / redirect_uri mismatch");
    }
    // PKCE: S256(code_verifier) must equal the stored challenge.
    const computed = sha256(b.code_verifier).toString("base64url");
    if (computed !== row.codeChallenge) {
      throw new ServiceError("invalid_grant", 400, "PKCE verification failed");
    }
    // THE OWNER'S ACCOUNT, read BEFORE THE BURN: the transaction below opens on it, and the fence
    // has to be its first statement. It also carries the cross-account refusal, for the reason the
    // verify ceremonies give: a cross-account exchange must not spend the code on its way to a 409.
    // A user gone under the code is the burn's own answer.
    refuseCrossAccountCredential(ctx, row.accountId);
    const owner = credentialContext(ctx, row.accountId);

    // THE BURN AND THE SESSION IT BUYS, ONE TRANSACTION, `claimDesktopLink`'s reason: committed
    // apart, a revoke landing between them found the code spent and no session yet. An account
    // erased under the exchange answers what its code answers once it is gone.
    const tokens = await this.inTransaction(owner, async (txCtx) => {
      const tx = asTx(txCtx);
      // Single-use, and the predicate is the enforcement. The `row.consumedAt` check
      // twenty lines up is a READ; without repeating the condition in the write, two token
      // exchanges carrying one authorization code both pass it and both get a full native
      // session. RFC 6749 §4.1.2 requires a used code to be rejected AND to revoke what it
      // issued precisely because these codes travel through a redirect URI where a second
      // party can see them.
      const burned = await tx.update(oauthAuthCodes)
        .set({ consumedAt: txCtx.now() })
        .where(and(eq(oauthAuthCodes.id, row.id), isNull(oauthAuthCodes.consumedAt)))
        .returning({ id: oauthAuthCodes.id });
      if (burned.length === 0) {
        throw new ServiceError("invalid_grant", 400, "invalid or expired authorization code");
      }

      const user = await this.loadUser(tx, row.userId);
      // A managed device must verify its own factor. Self-hosted sessions keep the
      // authorizing session's original time, so exchanging the code never extends it.
      // `familyId` IS THE CODE ROW'S ID, and that is the whole linkage a replay needs: without it
      // "revoke what this code issued" had nothing to name. A family id is an internal grouping key,
      // never presented as a credential, so it costs nothing and makes the revocation exact.
      const est = await this.establish(txCtx, user, {
        method: undefined, kind: "macos", ip: txCtx.ip, twofaAt: managed ? null : row.twofaAt, familyId: row.id,
      });
      return est.tokens!;
    }, {
      fence: {
        accountId: row.accountId,
        onErased: () => { throw new ServiceError("invalid_grant", 400, "invalid or expired authorization code"); },
      },
    });
    // The exchange signs a desktop app in, and that sign-in made the app's device row.
    await ringDeviceMade(owner, row.accountId);
    return tokens;
  }

  // ── The audit read (the lifecycle's device list/revoke moved to the base class) ──

  async listAudit(
    ctx: ServiceContext, opts: { cursor?: string; limit?: number } = {},
  ): Promise<{ items: AuthAuditEvent[]; nextCursor: string | null }> {
    const userId = this.requireUser(ctx);
    const db = asTx(ctx);
    // THE TOTAL CLAMP, not the arithmetic. `Math.min(Math.max(1, x), 200)` is correct for every
    // number and wrong for the two values that are not numbers in the arithmetic sense: `NaN`
    // survives it and drizzle then OMITS the limit clause entirely, and a fraction survives it and
    // reaches `bigint` as `invalid input syntax`. This route reads `Number(url.searchParams
    // .get("limit"))`, so the caller picks the double — it is the exemplar's own defect, on the
    // one page-limit path the sweep's first pass did not convert. See `clampPageLimit`.
    const limit = clampPageLimit(opts.limit, 50, 200);
    const rows = await db.select().from(authEvents)
      .where(eq(authEvents.userId, userId))
      .orderBy(desc(authEvents.at)).limit(limit);
    const items: AuthAuditEvent[] = rows.map((r) => ({
      at: r.at.toISOString(),
      event: r.event as AuthAuditEvent["event"],
      method: (r.method as AuthAuditEvent["method"]) ?? undefined,
      ip: r.ip ?? "",
      device: r.device ?? undefined,
    }));
    return { items, nextCursor: null };
  }

  /**
   * Authorization for the FACTOR-ENROLLMENT surface. Two admissible callers, not the same caller
   * — why these routes cannot simply carry `stepUp`: an ENROLLMENT-scoped session (onboarding's
   * FIRST factor — no `last_twofa_at`, never will have one, so a plain step-up gate would lock
   * onboarding out), and a FULL session with recent 2FA ("add another factor later"). Without the
   * second leg, ADDING a factor was strictly easier than REMOVING one: any still-valid-but-old
   * session could plant an attacker-controlled passkey and obtain durable independent access.
   * Same bar in both directions now.
   */
  private async requireEnrollmentOrStepUp(ctx: ServiceContext): Promise<void> {
    if (!ctx.sessionId) throw new ServiceError("step_up_required", 403, "recent 2FA re-assertion required");
    const db = asTx(ctx);
    const s = (await db.select().from(sessions).where(eq(sessions.id, ctx.sessionId)).limit(1))[0];
    if (!s || s.revokedAt) throw new ServiceError("unauthorized", 401, "no active session");
    if (s.scope === "enrollment") return;
    const last = s.lastTwofaAt?.getTime() ?? 0;
    if (ctx.now().getTime() - last > this.cfg.stepUpWindowMs) {
      throw new ServiceError("step_up_required", 403, "recent 2FA re-assertion required");
    }
  }

  /** Hold the caller before any credential write, after taking the user lock in the fence. */
  private async holdCredentialSession(ctx: ServiceContext, userId: string, allowEnrollment = false): Promise<boolean> {
    if (!ctx.sessionId) throw new ServiceError("unauthorized", 401, "no active session");
    const db = asTx(ctx);
    const [session] = await db.select().from(sessions).where(and(
      eq(sessions.id, ctx.sessionId), eq(sessions.userId, userId), eq(sessions.accountId, ctx.accountId),
    )).limit(1).for("update");
    const now = ctx.now().getTime();
    if (!session || session.revokedAt || session.accessExpiresAt.getTime() <= now) {
      throw new ServiceError("unauthorized", 401, "no active session");
    }
    if (allowEnrollment && session.scope === "enrollment" && (await this.enrolledMethods(db, userId)).length === 0) return true;
    if (session.scope !== "full" || !session.lastTwofaAt || now - session.lastTwofaAt.getTime() > this.cfg.stepUpWindowMs) {
      throw new ServiceError("step_up_required", 403, "recent 2FA re-assertion required");
    }
    return false;
  }

  // ── Internal: the enrollment mint (the full-session mint and refresh rotation live on the base class) ──

  /**
   * Mint the ENROLLMENT-SCOPED session; each property load-bearing: `scope='enrollment'` —
   * admitted only on the `enrollmentOk` routes; `lastTwofaAt` stays NULL — a password-only
   * session must never satisfy step-up; no `refresh_tokens` row and `refreshExpiresAt =
   * accessExpiresAt` — it dies in ~5 min whatever the client does; no `devices` row. It
   * SUPERSEDES any earlier enrollment session of the same user: re-entry used to accumulate live
   * siblings, so a token captured during one password-only window stayed usable after somebody
   * finished onboarding on a sibling — replayable into a passkey of the holder's choosing. At
   * most one password-only session per user may be live.
   */
  private async establishEnrollment(
    ctx: ServiceContext, user: typeof users.$inferSelect,
  ): Promise<EnrollmentSessionEstablished> {
    // BEFORE ANY WRITE, and `establish`'s guard does not cover this: an enrollment session is
    // minted here rather than there, so a live session for A submitting B's correct password to
    // `/auth/login` — with B holding no factor — reached the zero-factor arm and walked out with
    // B's enrollment session and its bearer token. The two mints needed the same refusal; only one
    // had it.
    refuseCrossAccountCredential(ctx, user.accountId);
    const db = asTx(ctx);
    const now = ctx.now();
    const token = generateToken();
    const expiresAt = new Date(now.getTime() + this.cfg.loginTokenTtlMs);

    await this.revokeEnrollmentSessions(db, user.id, now);
    const familyId = randomUUID();
    await db.insert(sessions).values({
      accountId: user.accountId, userId: user.id, deviceId: null, familyId,
      scope: "enrollment",
      accessTokenHash: hashToken(token),
      accessExpiresAt: expiresAt,
      refreshExpiresAt: expiresAt,
      lastTwofaAt: null,
      lastSeenAt: now,
    });

    await this.audit(db, user, "enrollment_started", "password", ctx);
    // Enrollment has checked no second factor. Only a full session marks this client known.
    const { pwKey } = this.passwordKeys(user.email, ctx);
    if (pwKey) await this.throttleReset(db, pwKey);

    // AN ENROLLMENT SESSION IS STILL A SESSION. This mint does not go through `establish` — it
    // writes its own row — so it needs its own report, and without one the zero-factor arms of
    // `/auth/login`, `/auth/verify-email` and `/auth/register` answered with an enrollment
    // credential and named nobody. Success tail, and inside a transaction the report is buffered
    // to the commit by `inTransaction`.
    ctx.noteCredentialAccount?.(user.accountId, familyId);
    return {
      status: "enrollment",
      user: await this.sessionUser(db, user.id),
      next: "enroll_2fa",
      enrollmentToken: token,
      expiresIn: Math.floor(this.cfg.loginTokenTtlMs / 1000),
    };
  }

  /**
   * EXCHANGE (not upgrade-in-place) the enrollment session for a full one when the first factor
   * lands — session-fixation hygiene: a privilege change mints a NEW session id and refresh
   * family, so a token observed during the password-only window can never replay as a full
   * credential. The revocation predicate is `user_id + scope='enrollment'`, NOT the presented
   * family: revoking only the caller's family left a sibling live and replayable into an
   * attacker-chosen passkey. Called only for an enrollment session already locked by
   * {@link holdCredentialSession} in this transaction.
   */
  private async exchangeEnrollmentSession(
    ctx: ServiceContext, userId: string,
    method: AuthAuditEvent["method"], client: "web" | "macos" = "web",
  ): Promise<SessionEstablished> {
    const db = asTx(ctx);
    const user = await this.loadUser(db, userId);
    await this.revokeEnrollmentSessions(db, userId, ctx.now());
    // The FIRST factor just landed (this is the enrollment→full exchange, reached only from a
    // successful `register`/`activate`/`verify`), so `now` is that factor's real time.
    return this.establish(ctx, user, {
      method, kind: client, twofaAt: ctx.now(),
      expected: this.deps.newDeviceMail === true && await this.isFirstSignIn(db, user, ctx.now()),
    });
  }

  /**
   * The account's first sign-in is no news; a factor enrolled again after a reset is. The trail forgets a sign-in after
   * a while, so an account older than that is not on its first one, whatever the trail still holds.
   */
  private async isFirstSignIn(db: Tx, user: typeof users.$inferSelect, now: Date): Promise<boolean> {
    if (user.createdAt.getTime() < now.getTime() - AUTH_EVENTS_RETENTION_MS) return false;
    const [before] = await db.select({ id: authEvents.id }).from(authEvents)
      .where(and(eq(authEvents.userId, user.id), eq(authEvents.event, "login"))).limit(1);
    return before === undefined;
  }

  // ── Internal: login-token & challenge lifecycle ─────────────────────────────

  /**
   * Resolve a first-factor login token — scoped to `purpose='login'`. Email verification put a
   * second kind of row in this table (a `purpose='email_verify'` token whose raw value is MAILED
   * to an inbox), and an unscoped lookup would make that mailed value presentable here — turning
   * "read one email" into a live first factor for every 2FA endpoint. The predicate keeps the two
   * token families non-interchangeable; `mail-service.test.ts` ("a mailed verification token is
   * not a login token") asserts it bites, with a `purpose='login'` row of identical shape as the
   * control.
   */
  private async peekLoginToken(
    ctx: ServiceContext, raw: string,
  ): Promise<{ id: string; accountId: string; userId: string }> {
    const digest = hashToken(raw);
    const [row] = await bridgeTx(keyedCredentialDb(ctx, digest)).select({
      id: loginTokens.id, accountId: loginTokens.accountId, userId: loginTokens.userId,
      consumedAt: loginTokens.consumedAt, expiresAt: loginTokens.expiresAt,
    }).from(loginTokens).where(and(eq(loginTokens.tokenHash, digest), eq(loginTokens.purpose, "login"))).limit(1);
    if (!row?.accountId || row.consumedAt || row.expiresAt.getTime() <= ctx.now().getTime()) {
      throw credentialRefused("login session expired");
    }
    return { id: row.id, accountId: row.accountId, userId: boundUserId(row.userId) };
  }

  /**
   * Burn a first-factor login token, and REFUSE if somebody else burned it first.
   * `peekLoginToken` reads and checks `consumedAt`; an unconditional `UPDATE … WHERE id` made the
   * pair a read-modify-write — two racing presentations both peek unconsumed, both verify, both
   * get a session from a single-use token. The `consumed_at IS NULL` predicate makes the write
   * the arbiter (as in `consumeInvite`); the loser is told what a stale token is always told.
   * Every caller awaits this BEFORE `establish`, in the transaction that writes the session, so the
   * loser never reaches a session and the winner's session commits with its burn.
   */
  private async consumeLoginToken(db: Tx, id: string, now: Date): Promise<void> {
    const claimed = await db.update(loginTokens)
      .set({ consumedAt: now })
      .where(and(eq(loginTokens.id, id), isNull(loginTokens.consumedAt)))
      .returning({ id: loginTokens.id });
    if (claimed.length === 0) {
      throw credentialRefused("login session expired");
    }
  }

  /**
   * OPEN a ceremony — the one door all three `…Options` methods write through, and the only place
   * the table is pruned. One helper rather than three inserts because the prune has to sit on
   * EVERY start: the table grows by one row per ceremony and by nothing else, so pruning here
   * makes the removal rate the growth rate.
   *
   * The prune's failure is SWALLOWED, and here that is right: these doors are AUTOCOMMIT, so the
   * insert above is already committed, the row the prune would have removed is unusable anyway,
   * and one kept row is no reason to refuse somebody's passkey.
   */
  private async openChallenge(
    db: Tx, ctx: ServiceContext,
    v: { userId?: string; loginTokenId?: string; challenge: string; type: string; origin: string },
  ): Promise<void> {
    const open = async (tx: Tx): Promise<void> => {
      await tx.insert(webauthnChallenges).values({
        // The account is named exactly when the user is (cloud 0100).
        ...(v.userId !== undefined ? { userId: v.userId, accountId: accountOfUser(v.userId) } : {}),
        ...(v.loginTokenId !== undefined ? { loginTokenId: v.loginTokenId } : {}),
        challenge: v.challenge, type: v.type,
        rpId: this.cfg.rpID, origin: v.origin,
        expiresAt: new Date(ctx.now().getTime() + this.cfg.webauthnChallengeTtlMs),
      });
    };
    // User ceremonies are fenced in their account. A login ceremony keeps the unowned
    // challenge format, and the insert and claim each name the single generated challenge.
    if (v.userId !== undefined) {
      await this.inTransaction(ctx, (txCtx) => open(asTx(txCtx)), { fence: { accountId: ctx.accountId } });
    } else {
      await open(bridgeTx(keyedCredentialDb(ctx, v.challenge)));
    }
    await pruneWebauthnChallenges(db, { now: ctx.now() }).catch(() => 0);
  }

  private async consumeChallenge(
    db: Tx, ctx: ServiceContext,
    // `challenge` narrows the claim to the ceremony the caller's assertion was actually signed
    // over (step-up passes it, from the assertion's own clientDataJSON) — without it, a caller
    // with several open ceremonies gets "the newest", which is how two overlapping step-ups
    // burned each other. It is a selector only: the signature check downstream still binds the
    // claimed row's challenge and origin.
    // `accountId` rides with `userId`: cloud 0100's index on the user arm leads with the account,
    // so a read that names the user alone would scan every open ceremony of the deployment.
    q: { userId?: string; accountId?: string; loginTokenId?: string; type: string; challenge?: string },
  ): Promise<typeof webauthnChallenges.$inferSelect> {
    const preds = [eq(webauthnChallenges.type, q.type), isNull(webauthnChallenges.consumedAt)];
    if (q.userId) preds.push(eq(webauthnChallenges.userId, q.userId));
    if (q.userId && q.accountId) preds.push(eq(webauthnChallenges.accountId, q.accountId));
    if (q.loginTokenId) preds.push(eq(webauthnChallenges.loginTokenId, q.loginTokenId));
    if (q.challenge) preds.push(eq(webauthnChallenges.challenge, q.challenge));
    const row = (await db.select().from(webauthnChallenges)
      .where(and(...preds)).orderBy(desc(webauthnChallenges.createdAt)).limit(1))[0];
    if (!row || row.expiresAt.getTime() <= ctx.now().getTime()) {
      throw credentialRefused("webauthn challenge expired");
    }
    // Single-use + origin/RP-ID binding. `rpID` stays single-valued — an equality check. The
    // ORIGIN is checked twice, answering different questions: (a) MEMBERSHIP — is the origin this
    // challenge was minted for still one this deployment serves? A row written before an origin
    // was removed (or by a differently-configured host sharing the database) must not be
    // completable. (b) PIN — does the verify request come from the same origin that OPENED the
    // ceremony? A deployment may allow several origins, and without this any of them could finish
    // another's ceremony. Native requests with no `Origin` header skip (b); their pin is still
    // enforced downstream, because `expectedOrigin` is `row.origin` and `clientDataJSON.origin`
    // is signed.
    if (row.rpId !== this.cfg.rpID || !allowedOrigins(this.cfg).includes(row.origin)) {
      throw credentialRefused("webauthn challenge origin mismatch");
    }
    if (ctx.origin != null && ctx.origin.trim() !== "" && tryNormalizeOrigin(ctx.origin) !== row.origin) {
      throw credentialRefused("webauthn challenge origin mismatch");
    }
    // CLAIM IT, do not merely mark it. The `isNull(consumedAt)` above is in the SELECT, so
    // an unconditional UPDATE here left the pair a read-modify-write: two verifies carrying
    // the same signed assertion both select the live challenge, both pass, and the
    // single-use property is gone — which for an authentication ceremony means one
    // captured `clientDataJSON` can be replayed. The predicate makes the write decide.
    const claimed = await db.update(webauthnChallenges)
      .set({ consumedAt: ctx.now() })
      .where(and(eq(webauthnChallenges.id, row.id), isNull(webauthnChallenges.consumedAt)))
      .returning({ id: webauthnChallenges.id });
    if (claimed.length === 0) {
      throw credentialRefused("webauthn challenge expired");
    }
    return row;
  }

  // ── Internal: throttle / lockout ────────────────────────────────────────────

  /**
   * The lockout READ, and it is NOT a gate.
   *
   * It reports whether `key` is locked RIGHT NOW and nothing else, so it is only ever correct
   * AFTER {@link throttleReserve} has atomically counted the attempt being answered — see
   * {@link twofaFail}, whose whole job is to upgrade a 401 into a 423 once the count it just
   * took crossed the threshold. Using it as the admission decision is the defect
   * {@link throttleReserve} exists to remove; do not reintroduce it in front of a verify.
   */
  private async throttleCheck(db: Tx, key: string, refuse: (until: Date) => ServiceError = lockedOut): Promise<void> {
    const row = (await db.select().from(authThrottle).where(eq(authThrottle.key, key)).limit(1))[0];
    if (row?.lockedUntil && row.lockedUntil.getTime() > Date.now()) throw refuse(row.lockedUntil);
  }

  /**
   * Admit or refuse ONE attempt, counting it in the SAME statement that decides. `throttleCheck`
   * was a pure read, so the real bound was the attacker's concurrency (`auth-throttle.pg.test.ts`
   * measured 40 concurrent guesses all reaching the hasher). Count and decision are ONE `INSERT …
   * ON CONFLICT DO UPDATE … RETURNING`. A live lock refuses WITHOUT counting (else hammering
   * slides `locked_until` for ever); an expired lock or rolled window restarts at 1; otherwise
   * increment. The lock installs only when the count EXCEEDS `maxFailures`: reaching it exactly
   * is admitted, and {@link throttleRefund} keeps a correct password one short from ever locking.
   * Raw `sql` templates take ISO strings, never `Date`s — a 500 on every failed login otherwise.
   */
  private async throttleReserve(db: Tx, key: string, policy: ThrottlePolicy = this.passwordPolicy()): Promise<void> {
    const now = new Date();
    const max = policy.max;
    const nowIso = now.toISOString();
    const windowFloor = new Date(now.getTime() - policy.windowMs).toISOString();
    const lockUntilDate = new Date(now.getTime() + policy.lockoutMs);
    const lockUntil = lockUntilDate.toISOString();

    const live = sql`(${authThrottle.lockedUntil} is not null and ${authThrottle.lockedUntil} > ${nowIso}::timestamptz)`;
    const served = sql`(${authThrottle.lockedUntil} is not null and ${authThrottle.lockedUntil} <= ${nowIso}::timestamptz)`;
    const rolled = sql`${authThrottle.windowStartedAt} < ${windowFloor}::timestamptz`;
    const next = sql`case when ${live} then ${authThrottle.failures}
                          when ${served} then 1
                          when ${rolled} then 1
                          else ${authThrottle.failures} + 1 end`;

    const [row] = await db.insert(authThrottle)
      .values({
        key, failures: 1, windowStartedAt: now, updatedAt: now,
        lockedUntil: 1 > max ? lockUntilDate : null,
      })
      .onConflictDoUpdate({
        target: authThrottle.key,
        set: {
          failures: key.startsWith(THROTTLE_PREFIX.clientFailures) && policy.lockoutMs > 0
            ? sql`least(${next}, ${max})` : next,
          windowStartedAt: sql`case when ${live} then ${authThrottle.windowStartedAt}
                                    when ${served} then ${nowIso}::timestamptz
                                    when ${rolled} then ${nowIso}::timestamptz
                                    else ${authThrottle.windowStartedAt} end`,
          lockedUntil: sql`case when ${live} then ${authThrottle.lockedUntil}
                                when (${next}) > ${max} then ${lockUntil}::timestamptz
                                when ${served} then null
                                when ${rolled} then null
                                else ${authThrottle.lockedUntil} end`,
          updatedAt: now,
        },
      })
      .returning({ failures: authThrottle.failures, lockedUntil: authThrottle.lockedUntil });

    // A missing row can only mean the write did not happen, and "we could not count this
    // attempt" must REFUSE rather than admit — `ip-throttle.ts:77-80` makes the same call for
    // the same reason. The other default leaves the endpoint unbounded exactly when its counter
    // is broken.
    if (!row) throw policy.refuse(lockUntilDate);
    if (row.lockedUntil && row.lockedUntil.getTime() > Date.now()) throw policy.refuse(row.lockedUntil);
    // The floor beneath arm 3: a `lockoutMs` of 0 would leave the statement's lock already
    // expired, so the count itself has to be able to refuse.
    if (row.failures > max) throw policy.refuse(lockUntilDate);
  }

  /**
   * The attempt {@link throttleReserve} counted has now FAILED: install the lock if the count
   * reached the policy. One statement, compared server-side against the row's own column, so two
   * concurrent failures cannot disagree about the threshold. It does not increment — the
   * reservation did, and counting twice would halve the budget. A live lock is left as it is
   * rather than extended (arm 1's reason). No INSERT arm: every call site reserves the same key
   * first, so the row exists.
   */
  private async throttleLock(db: Tx, key: string, policy: ThrottlePolicy = this.passwordPolicy()): Promise<void> {
    const now = new Date();
    const nowIso = now.toISOString();
    const lockUntil = new Date(now.getTime() + policy.lockoutMs).toISOString();
    await db.update(authThrottle)
      .set({
        lockedUntil: sql`case
          when ${authThrottle.lockedUntil} is not null and ${authThrottle.lockedUntil} > ${nowIso}::timestamptz
            then ${authThrottle.lockedUntil}
          when ${authThrottle.failures} >= ${policy.max} then ${lockUntil}::timestamptz
          else ${authThrottle.lockedUntil} end`,
        updatedAt: now,
      })
      .where(eq(authThrottle.key, key));
  }

  /**
   * Give back the ONE attempt this request reserved, because the credential was RIGHT. Not {@link
   * throttleReset}: a full reset would launder the second-factor counter — correct password
   * (zeroes `user:<id>`), wrong TOTP, repeat, never reaching the 2FA lockout. So this decrements
   * exactly what was reserved and clears the lock only if the remainder is back under policy;
   * `throttleReset` still runs on a COMPLETED login. Without this, a right password whose second
   * factor is outstanding would spend budget: five visits to the 2FA screen would lock an account
   * on which nothing failed.
   */
  private async throttleRefund(db: Tx, key: string, policy: ThrottlePolicy = this.passwordPolicy()): Promise<void> {
    const back = sql`greatest(${authThrottle.failures} - 1, 0)`;
    await db.update(authThrottle)
      .set({
        failures: back,
        lockedUntil: sql`case when (${back}) >= ${policy.max} then ${authThrottle.lockedUntil} else null end`,
        updatedAt: new Date(),
      })
      .where(eq(authThrottle.key, key));
  }

  /**
   * Cloud 0043's read — see the base declaration in `SessionLifecycle`. Bound here to no account
   * and keyed by the token's digest, as the session's own look-up is: the token resolved to
   * nothing, so no account is known, and the account answered is the row's.
   */
  override async bearerOfErasedAccount(db: UnboundDb, token: string, now: Date): Promise<string | null> {
    const digest = hashToken(token);
    return erasedBearerAccount(bridgeTx(bindDb(db, { account: null, key: digest })), digest, now);
  }

  protected override async throttleReset(db: Tx, key: string): Promise<void> {
    await db.update(authThrottle).set({ failures: 0, lockedUntil: null, updatedAt: new Date() })
      .where(eq(authThrottle.key, key));
  }

  /**
   * A COMPLETED sign-in (a session minted, the second factor passed where there is one): it clears
   * this client's password bucket and the factor counter, and marks the client KNOWN for the
   * address, the one thing that exempts it from the address ceiling. Never on a password alone:
   * `known:` is what a stranger would need to get past the ceiling. `pwa:` and `factor-day:` stay.
   */
  protected override async signInCompleted(
    db: Tx, user: typeof users.$inferSelect, ctx: ServiceContext, made: SignInMade,
  ): Promise<void> {
    const { pwKey, hA, hC } = this.passwordKeys(user.email, ctx);
    await this.throttleReset(db, `user:${user.id}`);
    // Read before the marker below makes this client known. A client nobody can identify is not called new.
    const told = !!this.deps.newDeviceMail && !!this.deps.mail && !made.expected
      && (made.named || (hC !== null && await this.isNewsFrom(db, hA, hC)));
    if (told) await this.noteNotice(db, signInNoticeKey(made.sessionId), user);
    if (pwKey === null || hC === null) return;
    await this.throttleReset(db, pwKey);
    const now = new Date();
    await db.insert(authThrottle)
      .values({ key: `${THROTTLE_PREFIX.knownClient}${hA}:${hC}`, failures: 0, windowStartedAt: now, updatedAt: now })
      // A sign-in nobody is told about leaves the mail owed for this network: another browser may still come back.
      .onConflictDoUpdate({ target: authThrottle.key, set: { ...(told ? { failures: 0 } : {}), windowStartedAt: now, updatedAt: now } });
  }

  /**
   * A password just VERIFIED under an older cost is written again at the current one. A compare-
   * and-set on the old hash, so a password changed underneath is never overwritten; best-effort,
   * so a failed rehash never fails the sign-in (the next one tries again). Never a forced reset.
   * Answers the hash the row holds for this password afterwards, which `login` binds its first
   * step to: the fresh one when the write landed. A missed write means another sign-in rewrote the
   * same password first, or the password changed; only the first still verifies, so the row's hash
   * is answered only then, and a change leaves the one verified, which no longer matches.
   */
  private async rehashIfStale(db: Tx, userId: string, stored: string, password: string): Promise<string> {
    const hasher = this.deps.passwordHasher;
    if (!hasher.needsRehash?.(stored)) return stored;
    try {
      const fresh = await hasher.hash(password);
      const written = await db.update(credentials).set({ passwordHash: fresh, updatedAt: new Date() })
        .where(and(eq(credentials.userId, userId), eq(credentials.passwordHash, stored)))
        .returning({ id: credentials.id });
      if (written.length > 0) return fresh;
      const [row] = await db.select({ hash: credentials.passwordHash }).from(credentials)
        .where(eq(credentials.userId, userId)).limit(1);
      return row !== undefined && row.hash !== stored && await hasher.verify(password, row.hash) ? row.hash : stored;
    } catch {
      /* the stored hash still verifies; the next sign-in rehashes */
      return stored;
    }
  }

  /**
   * The password keys for an address and this request's client — {@link login}. An UNKNOWN client
   * (`ctx.ip` empty: a trusted proxy that named nobody) has no client key, so `pwKey` and `hC` are
   * null: it takes no lock (five strangers could otherwise lock the holder out) and earns no
   * known-marker (which would exempt every unknown client from the ceiling). The ceiling bounds it.
   */
  private passwordKeys(email: string, ctx: ServiceContext): { pwKey: string | null; ceilingKey: string; hA: string; hC: string | null } {
    const hA = this.keys.address(email.trim().toLowerCase());
    const ip = addressUnitOf(ctx.ip);
    const hC = ip === "" ? null : this.keys.client(ip);
    const pwKey = hC === null ? null : `${THROTTLE_PREFIX.password}${hA}:${hC}`;
    return { pwKey, ceilingKey: `${THROTTLE_PREFIX.addressCeiling}${hA}`, hA, hC };
  }

  /**
   * Beside the clients known for the address, and kept and erased as they are: the marker an app that signed itself out
   * still holds, the digest of its last refresh token, digested once more. The session records are pruned sooner.
   */
  private ownSignOutKey(email: string, install: { digest: string; cls: InstallClass }): string {
    const hA = this.keys.address(email.trim().toLowerCase());
    const marker = sha256(`install:${install.cls}:${install.digest}`).toString("hex").slice(0, 32);
    return `${THROTTLE_PREFIX.knownClient}${hA}:${marker}`;
  }

  protected override async noteOwnSignOut(db: Tx, which: SQL, now: Date): Promise<void> {
    if (!this.deps.newDeviceMail) return;
    const [left] = await db.select({ email: users.email, kind: devices.kind, digest: refreshTokens.tokenHash })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .innerJoin(devices, eq(devices.id, sessions.deviceId))
      .innerJoin(refreshTokens, eq(refreshTokens.familyId, sessions.familyId))
      .where(and(which, isNull(sessions.revokedAt), isNull(refreshTokens.revokedAt)))
      .orderBy(desc(refreshTokens.createdAt)).limit(1);
    const cls = left ? installClassOf(left.kind, true) : null;
    if (!left || cls === null) return;
    await db.insert(authThrottle)
      .values({ key: this.ownSignOutKey(left.email, { digest: left.digest, cls }), failures: 0, windowStartedAt: now, updatedAt: now })
      .onConflictDoUpdate({ target: authThrottle.key, set: { windowStartedAt: now, updatedAt: now } });
  }

  protected override async takeOwnSignOut(
    db: Tx, user: typeof users.$inferSelect, install: { digest: string; cls: InstallClass }, now: Date,
  ): Promise<boolean> {
    if (!this.deps.newDeviceMail) return false;
    // Used up by going out of date, for the clean-up to take: one update, so two sign-ins cannot both use it.
    const used = await db.update(authThrottle).set({ windowStartedAt: new Date(0), updatedAt: now })
      .where(and(
        eq(authThrottle.key, this.ownSignOutKey(user.email, install)),
        gt(authThrottle.windowStartedAt, new Date(now.getTime() - KNOWN_CLIENT_RETENTION_MS)),
      ))
      .returning({ id: authThrottle.id });
    return used.length > 0;
  }

  /**
   * Browsers were signed out from another place: the next sign-in from each known network is told. A browser has no
   * device row, so which network was whose is not known, and the asking one counts too: two browsers can share it.
   * `failures` 1 on a marker says so, and the sign-in that is told clears it. The marker's age stays as it is: it
   * spares its holder the address ceiling, and nobody is to be locked out by a sign-out.
   */
  protected override async browsersSignedOut(db: Tx, userId: string, ctx: ServiceContext): Promise<void> {
    if (!this.deps.newDeviceMail) return;
    const user = await this.loadUser(db, userId);
    const hA = this.keys.address(user.email.trim().toLowerCase());
    await db.update(authThrottle).set({ failures: 1, updatedAt: ctx.now() })
      .where(like(authThrottle.key, `${THROTTLE_PREFIX.knownClient}${hA}:%`));
  }

  /** Whether a sign-in from this client is news to the person: it is not known, or a browser was signed out since. */
  private async isNewsFrom(db: Tx, hA: string, hC: string): Promise<boolean> {
    const [owed] = await db.select({ id: authThrottle.id }).from(authThrottle)
      .where(and(eq(authThrottle.key, `${THROTTLE_PREFIX.knownClient}${hA}:${hC}`), gt(authThrottle.failures, 0))).limit(1);
    return owed !== undefined || !await this.isKnownClient(db, hA, hC);
  }

  /** Has this client completed a sign-in to this address within the retention? */
  private async isKnownClient(db: Tx, hA: string, hC: string): Promise<boolean> {
    const row = (await db.select({ at: authThrottle.windowStartedAt }).from(authThrottle)
      .where(eq(authThrottle.key, `${THROTTLE_PREFIX.knownClient}${hA}:${hC}`)).limit(1))[0];
    return row !== undefined && row.at.getTime() > Date.now() - KNOWN_CLIENT_RETENTION_MS;
  }

  /**
   * Reject an already limited client without allocating a new counter for each address.
   * Reserve the pair first so concurrent requests for one account occupy at most five
   * client slots. A later refusal gives back only the reservations this attempt made.
   */
  private async reservePasswordKeys(
    db: Tx, keys: { pwKey: string | null; ceilingKey: string; hA: string }, known: boolean,
    recipient: () => Promise<NoticeRecipient | undefined>,
    client?: { key: string; policy: ThrottlePolicy },
  ): Promise<void> {
    if (client) await this.throttleCheck(db, client.key, client.policy.refuse);
    if (keys.pwKey) await this.throttleReserve(db, keys.pwKey);
    let counted = false;
    try {
      if (client) {
        await this.throttleReserve(db, client.key, client.policy);
        counted = true;
      }
      if (!known) await this.reserveCeiling(db, keys.ceilingKey, keys.hA, recipient);
    } catch (err) {
      if (counted && client) await this.throttleRefund(db, client.key, client.policy).catch(() => undefined);
      if (keys.pwKey) await this.throttleRefund(db, keys.pwKey).catch(() => undefined);
      throw err;
    }
  }

  private async noticeRecipient(ctx: ServiceContext, email: string): Promise<NoticeRecipient | undefined> {
    const key = isCredentialKey(email) ? email : null;
    const [row] = await bridgeTx(keyedCredentialDb(ctx, key)).select({ id: users.id, accountId: users.accountId })
      .from(users).where(eq(users.email, key ?? "")).limit(1);
    return row;
  }

  /** Reserve the address ceiling; the refusal that trips it owes the account a notice ({@link noteNotice}). */
  private async reserveCeiling(
    db: Tx, key: string, hA: string, recipient: () => Promise<NoticeRecipient | undefined>,
  ): Promise<void> {
    try {
      await this.throttleReserve(db, key, this.ceilingPolicy());
    } catch (err) {
      if (err instanceof ServiceError && err.code === "sign_in_slowed") {
        await this.noteNotice(db, `${THROTTLE_PREFIX.notice}ceiling:${hA}`, await recipient());
      }
      throw err;
    }
  }

  /**
   * Record that a security notice is owed — an intent row, drained off the response path by
   * {@link drainSecurityNotices}. At most one per key per {@link NOTICE_EVERY_MS}: a row younger
   * than that is left alone. `failures` 1 = owed, 0 = sent; `window_started_at` = when it was owed.
   */
  private async noteNotice(db: Tx, key: string, recipient: NoticeRecipient | undefined): Promise<void> {
    const now = new Date();
    const horizon = new Date(now.getTime() - NOTICE_EVERY_MS).toISOString();
    const notice = {
      failures: 1, lockedUntil: null, windowStartedAt: now, updatedAt: now,
      noticeAccountId: recipient?.accountId ?? null, noticeUserId: recipient?.id ?? null,
    };
    await db.insert(authThrottle)
      .values({ key, ...notice })
      .onConflictDoUpdate({
        target: authThrottle.key,
        set: notice,
        setWhere: sql`${authThrottle.windowStartedAt} < ${horizon}::timestamptz`,
      });
  }

  /**
   * SEND THE SECURITY NOTICES {@link noteNotice} RECORDED, off every response path: an inline
   * send on the registered branch alone is a timing oracle an attacker triggers on purpose at the
   * ceiling. Run by the internal cron door and the self-hosted server's schedule; bounded per run.
   * Each row is CLAIMED before its send (two drains never mail twice); a failed send gives it back, and
   * so does a warning over its address's hourly allowance, which the next runs try again. A mail about a
   * new sign-in over its own allowance is dropped, the ones before it said the same.
   * An address with no account behind it is dropped: there is nobody to tell.
   */
  async drainSecurityNotices(
    ctx: ServiceContext, limit = 50, roster?: PassRoster,
  ): Promise<{ sent: number; dropped: number; failed: number }> {
    assertPassWalk(ctx.db);
    const out = { sent: 0, dropped: 0, failed: 0 };
    const mail = this.deps.mail;
    if (!mail) return out;
    const db = asTx(ctx);
    const now = ctx.now();
    const ready = or(isNull(authThrottle.lockedUntil), lte(authThrottle.lockedUntil, now));
    const owed = await db.select({
      key: authThrottle.key, accountId: authThrottle.noticeAccountId, userId: authThrottle.noticeUserId,
      queuedAt: authThrottle.windowStartedAt,
    }).from(authThrottle)
      .where(and(like(authThrottle.key, `${THROTTLE_PREFIX.notice}%`), eq(authThrottle.failures, 1), ready))
      .orderBy(authThrottle.updatedAt, authThrottle.id).limit(limit);
    const legacyFactors = new Set<string>();
    for (const notice of owed) {
      const [, kind, id] = notice.key.split(":");
      if (notice.accountId === null && kind === "factor" && id && UUID_SHAPE.test(id)) legacyFactors.add(id);
    }
    const legacyAccounts = new Map<string, string>();
    if (roster && legacyFactors.size > 0) {
      for (let offset = 0; legacyAccounts.size < legacyFactors.size; offset += limit) {
        const page = await roster(limit, offset);
        for (const row of page) if (legacyFactors.has(row.id)) legacyAccounts.set(row.id, row.accountId);
        if (page.length < limit) break;
      }
    }
    let unresolved = 0;
    for (const notice of owed) {
      const [, kind = "", subject = ""] = notice.key.split(":");
      const userId = notice.userId ?? (legacyFactors.has(subject) ? subject : null);
      let accountId = notice.accountId ?? (userId === null ? null : legacyAccounts.get(userId) ?? null);
      if (!roster && !accountId && userId) {
        // A standalone store can resolve a legacy factor notice by its user ID.
        const [legacy] = await db.select({ accountId: users.accountId }).from(users).where(eq(users.id, userId)).limit(1);
        accountId = legacy?.accountId ?? null;
      }
      const recipient = accountId ? credentialContext(ctx, accountId) : null;
      const scoped = recipient ? asTx(recipient) : db;
      // A closed account is told nothing more, also while its rows are still being removed.
      const [who] = accountId && userId ? await scoped.select({ email: users.email, proven: users.emailVerifiedAt }).from(users)
        .innerJoin(accounts, eq(accounts.id, users.accountId))
        .where(and(eq(users.id, userId), eq(users.accountId, accountId), isNull(accounts.erasedAt))).limit(1) : [];
      const settings = who && accountId ? (await scoped.select({ locale: accountSettings.locale }).from(accountSettings)
        .where(eq(accountSettings.accountId, accountId)).limit(1))[0] : undefined;
      const sameNotice = and(eq(authThrottle.key, notice.key), eq(authThrottle.windowStartedAt, notice.queuedAt));
      const claim = (h: Tx) => h.update(authThrottle).set({ failures: 0, updatedAt: new Date() })
        .where(and(sameNotice, eq(authThrottle.failures, 1), ready)).returning({ key: authThrottle.key });
      // Claimed under the account's fence: an account that closed since the read above is told nothing either.
      const taken = who && recipient
        ? await this.inTransaction(recipient, (txCtx) => claim(asTx(txCtx)), { fence: { accountId: recipient.accountId, onErased: () => null } })
        : null;
      const claimed = taken ?? await claim(scoped);
      if (claimed.length === 0) continue;
      if (!who || !recipient || taken === null) {
        if (kind === "ceiling" && notice.userId === null) unresolved += 1;
        out.dropped += 1;
        continue;
      }
      let sent = false;
      let unsendable = false;
      const locale = mailLocaleOf(settings?.locale) ?? "en";
      try {
        const r = kind === "signin"
          ? await mail.sendNewDeviceSignIn(recipient, {
            to: who.email, locale, proven: who.proven !== null, ...await this.signInTold(scoped, userId!, notice.key, notice.queuedAt),
          })
          : kind === "password"
            ? await mail.sendSecurityNotice(recipient, { to: who.email, kind: "password_changed", at: notice.queuedAt, locale })
            : await mail.sendSecurityNotice(recipient, {
              to: who.email, kind: kind === "factor" ? "factor_refused" : "sign_in_slowed", at: ctx.now(), locale,
            });
        sent = r.status === "sent";
        unsendable = r.status === "skipped" && (kind === "signin" || r.reason !== "rate_limited");
      } catch {
        // A failed delivery gives this same claim back. A newer notice stays as queued.
        sent = false;
      }
      if (sent) { out.sent += 1; continue; }
      if (unsendable) { out.dropped += 1; continue; }
      out.failed += 1;
      await scoped.update(authThrottle).set({
        failures: 1, updatedAt: new Date(), lockedUntil: new Date(ctx.now().getTime() + NOTICE_RETRY_MS),
      }).where(sameNotice);
    }
    if (unresolved > 0) authLog.info("security_notices_unresolved", { count: unresolved });
    return out;
  }

  /**
   * What the mail about a new sign-in says of it: the app's own name where it has a device row, else the
   * browser's in a few closed words, and the address and the time the trail recorded. The notice names its
   * session only by a digest; a session gone since leaves the time alone.
   */
  private async signInTold(
    db: Tx, userId: string, key: string, queuedAt: Date,
  ): Promise<{ device: string; ip: string | null; at: Date }> {
    const recent = await db.select({ id: sessions.id, at: sessions.createdAt, label: devices.label, ip: devices.ip })
      .from(sessions).leftJoin(devices, eq(devices.id, sessions.deviceId))
      .where(eq(sessions.userId, userId)).orderBy(desc(sessions.createdAt)).limit(SIGN_IN_NOTICE_SCAN);
    const made = recent.find((s) => signInNoticeKey(s.id) === key);
    if (!made) return { device: "", ip: null, at: queuedAt };
    // The mint and its trail row are one transaction, so the database stamped both with one instant.
    const [trail] = await db.select({ ip: authEvents.ip, browser: authEvents.device }).from(authEvents)
      .where(and(eq(authEvents.userId, userId), eq(authEvents.event, "login"), eq(authEvents.at, sql`(
        select ${sessions.createdAt} from ${sessions} where ${sessions.id} = ${made.id})`)))
      .limit(1);
    return { device: made.label || browserOf(trail?.browser), ip: made.ip || (trail?.ip ?? null), at: made.at };
  }

  private passwordPolicy(): ThrottlePolicy {
    return { max: this.cfg.maxFailures, windowMs: this.cfg.failureWindowMs, lockoutMs: this.cfg.lockoutMs, refuse: lockedOut };
  }

  /** The address ceiling: the rest of the window, as 429. */
  private ceilingPolicy(): ThrottlePolicy {
    return { max: this.cfg.maxAddressFailures, windowMs: this.cfg.failureWindowMs, lockoutMs: this.cfg.failureWindowMs, refuse: signInSlowed };
  }

  /** The pre-session second factor's day cap. */
  private factorDayPolicy(): ThrottlePolicy {
    return { max: this.cfg.maxFactorFailuresPerDay, windowMs: this.cfg.factorDayMs, lockoutMs: this.cfg.factorDayMs, refuse: lockedOut };
  }

  /**
   * A second factor was presented and refused.
   *
   * The attempt was already COUNTED by the `throttleReserve` at the top of the verify — this
   * only installs the lock if that count reached the threshold, and then re-reads it so the
   * refusal that crossed the line answers 423 itself rather than 401 followed by a 423 on the
   * next try.
   */
  private async twofaFail(
    db: Tx, user: typeof users.$inferSelect, ctx: ServiceContext, preSession = false,
  ): Promise<void> {
    const dayKey = `${THROTTLE_PREFIX.factorDay}${user.id}`;
    await this.throttleLock(db, `user:${user.id}`);
    if (preSession) await this.throttleLock(db, dayKey, this.factorDayPolicy());
    await this.audit(db, user, "2fa_failed", undefined, ctx);
    // Surface lockout immediately if this failure crossed a threshold. A pre-session lock just
    // installed means somebody holds the password: the account is owed a notice ({@link noteNotice}).
    try {
      await this.throttleCheck(db, `user:${user.id}`);
      if (preSession) await this.throttleCheck(db, dayKey);
    } catch (err) {
      if (preSession) await this.noteNotice(db, `${THROTTLE_PREFIX.notice}factor:${user.id}`, user);
      throw err;
    }
  }

  /**
   * Was this refused code a REPLAY — a code that verifies against the secret but whose
   * timestep the single-use guard already spent? The open verify (`afterStep: null`) is the
   * same HMAC walk the guarded one just did, so the two can only disagree on the step bound.
   */
  private replayedTotp(secret: string, code: string, now: Date): boolean {
    return verifyTotp({ secret, token: code, now, window: this.cfg.totpWindow, afterStep: null }).valid;
  }

  /**
   * Finalize a refused TOTP presentation — a counted failure, or a REPLAY that must not burn a
   * lockout slot. The single-use-per-timestep guard means the code that just signed someone in
   * FAILS when retyped seconds later at the step-up sheet. Counting those as attempts locked real
   * people out: measured, five presentations of one just-consumed code in eleven seconds produced
   * a fifteen-minute lockout with nothing guessed. The lockout prices GUESSING, and a replay is
   * not a guess: reaching this arm requires a code that VERIFIES against the secret. The outward
   * refusal is byte-identical to the wrong-code arm, so no oracle; the audit row says
   * `2fa_failed` with a replay detail.
   */
  private async twofaRefused(
    db: Tx, user: typeof users.$inferSelect, ctx: ServiceContext, replayed: boolean, preSession = false,
  ): Promise<void> {
    if (!replayed) return this.twofaFail(db, user, ctx, preSession);
    await this.throttleRefund(db, `user:${user.id}`);
    if (preSession) await this.throttleRefund(db, `${THROTTLE_PREFIX.factorDay}${user.id}`, this.factorDayPolicy());
    await this.audit(db, user, "2fa_failed", undefined, ctx, "single-use timestep replayed");
  }

  // ── Internal: user / factor helpers ─────────────────────────────────────────

  private async webauthnCreds(db: Tx, userId: string): Promise<StoredWebauthnCredential[]> {
    const rows = await db.select().from(webauthnCredentials).where(eq(webauthnCredentials.userId, userId));
    return rows.map((r) => ({
      credentialId: r.credentialId, publicKey: r.publicKey,
      counter: r.counter, transports: (r.transports as string[]) ?? [],
    }));
  }

  private async enrolledMethods(db: Tx, userId: string): Promise<Method[]> {
    const e = await this.twofaEnrolled(db, userId);
    const methods: Method[] = [];
    if (e.webauthn) methods.push("webauthn");
    if (e.totp) methods.push("totp");
    if (e.recoveryCodes) methods.push("recovery_code");
    return methods;
  }

  private async hasActiveTotp(db: Tx, userId: string): Promise<boolean> {
    return (await db.select({ id: totpSecrets.id }).from(totpSecrets)
      .where(and(eq(totpSecrets.userId, userId), eq(totpSecrets.activated, true))).limit(1)).length > 0;
  }

  protected override async twofaEnrolled(db: Tx, userId: string): Promise<TwofaEnrolled> {
    const wa = (await db.select({ id: webauthnCredentials.id }).from(webauthnCredentials)
      .where(eq(webauthnCredentials.userId, userId)).limit(1)).length > 0;
    const totp = await this.hasActiveTotp(db, userId);
    const generation = await this.unusedRecoveryBatch(db, userId);
    return { webauthn: wa, totp, recoveryCodes: generation !== undefined,
      ...(generation === undefined ? {} : { recoveryGeneration: generation.batchId, recoveryCount: generation.remaining }) };
  }

  protected override async audit(
    db: Tx, user: typeof users.$inferSelect | null,
    event: AuthAuditEvent["event"], method: AuthAuditEvent["method"] | undefined, ctx: ServiceContext,
    detail?: string,
  ): Promise<void> {
    // An audit inside a transaction must inherit its account fence. A standalone account audit
    // opens a transaction with the fence first and holds it until the insert commits.
    const fenced = fencedAccountOf(db);
    if (fenced === undefined && inTransactionHandle(db)) {
      throw new Error(`auth audit inside a transaction the fence did not open: ${event}`);
    }
    if (user != null && fenced !== undefined && fenced !== user.accountId) {
      throw new Error(`auth audit in a transaction fenced for another account: ${event}`);
    }
    if (user != null && fenced === undefined) {
      const { accountId } = user;
      try {
        await fencedAccountWrite(bridgeTx(dbFor(bridgeDb(db), accountId)), { accountId }, insert);
      } catch (err) {
        // A user can also disappear before the fence is taken, without an account stamp.
        if (!(err instanceof AccountErasedError) && !isForeignKeyViolation(err)) throw err;
      }
    } else {
      await insert(db);
    }

    async function insert(tx: Tx) {
      await tx.insert(authEvents).values({
        accountId: user?.accountId ?? null, userId: user?.id ?? null,
        event, method: method ?? null, ip: ctx.ip ?? null, device: detail ?? ctx.userAgent ?? null,
      });
    }
  }

  /**
   * The base hook's ONCE, on the trail itself: the row is skipped when this user already has one of
   * this event whose `device` starts with `key` inside the window. Measured on the DATABASE's clock,
   * the one `at` is stamped with, so a skewed app clock cannot widen or empty the window.
   */
  protected override async auditOnce(
    db: Tx, user: typeof users.$inferSelect | null, event: AuthAuditEvent["event"], ctx: ServiceContext,
    detail: string, key: string, withinMs: number,
  ): Promise<void> {
    if (user != null) {
      const [seen] = await db.select({ id: authEvents.id }).from(authEvents)
        .where(and(
          eq(authEvents.userId, user.id), eq(authEvents.event, event), like(authEvents.device, `${key}%`),
          gt(authEvents.at, sql`now() - make_interval(secs => ${Math.ceil(withinMs / 1000)})`),
        ))
        .limit(1);
      if (seen) return;
    }
    await this.audit(db, user, event, undefined, ctx, detail);
  }

  /**
   * The hosted revoke takes the device's WAKE REGISTRATIONS down with its sessions.
   * `push_subscriptions` rows carry the registering session's `device_id`, so revoking a paired
   * phone must also stop the worker POSTing wakes to its UnifiedPush endpoint — a revoked device
   * still receiving "something changed" is a take-back that did not take everything. The prune
   * runs AFTER the base revoke so a step-up refusal deletes nothing, and lives HERE because the
   * base class also serves the desktop engine, whose mail-only database has no push table.
   */
  override async revokeDevice(
    ctx: ServiceContext, deviceId: string, opts: { requireStepUp?: boolean } = {},
  ): Promise<void> {
    await super.revokeDevice(ctx, deviceId, opts);
    await asTx(ctx).delete(pushSubscriptions).where(and(
      eq(pushSubscriptions.accountId, ctx.accountId),
      eq(pushSubscriptions.deviceId, deviceId),
    ));
  }

  /**
   * Signing out a device takes its wake registration with it — {@link revokeDevice}'s rule, on the
   * door people actually use: a phone that forgot a server kept a live row, its endpoint answering 2xx
   * for ever. HERE, not `SessionLifecycle`: the desktop-host door's database has no push table.
   * The session arms prune wake registrations and unused mailbox grants in the same transaction
   * after `super.logout`. Refresh sign-out prunes each family on its account handle after revocation.
   */
  override async logout(
    ctx: ServiceContext, b: {
      allDevices?: boolean; refreshToken?: string; expectedFamily?: string; browser?: boolean; expectedAccount?: string;
    } = {},
  ): Promise<{ familyIds: string[] }> {
    if (!b.allDevices && b.refreshToken !== undefined) return super.logout(ctx, b);
    // Asked before the fence, which needs the session's account: the same 401 `super.logout` gives.
    this.requireUser(ctx);
    return this.inTransaction(ctx, async (txCtx) => {
      const out = await super.logout(txCtx, b);
      const db = asTx(txCtx);
      const mine = txCtx.userId;
      if (b.allDevices && mine) {
        // ── SCOPED TO THIS USER'S DEVICES, because that is what the base logout revoked ───────
        //
        // `super.logout`'s mass arm revokes sessions and refresh families for `ctx.userId`
        // alone; an account can hold several users, and deleting every push row on the ACCOUNT
        // took another user's registrations down while that user stayed signed in — a take-back
        // reaching past the thing it was taking back. The device rows carry the user, so the
        // prune follows the same scope the revoke used; a browser's rows go by their family, below.
        await db.delete(pushSubscriptions).where(and(
          eq(pushSubscriptions.accountId, txCtx.accountId),
          inArray(
            pushSubscriptions.deviceId,
            db.select({ id: devices.id }).from(devices)
              .where(and(eq(devices.accountId, txCtx.accountId), eq(devices.userId, mine))),
          ),
        ));
      }
      await this.pruneWakeRegistrations(db, out.familyIds);
      await this.pruneDeviceGrants(db, out.familyIds);
      return out;
    }, { fence: { accountId: ctx.accountId, onErased: () => ({ familyIds: [] }) } });
  }

  protected override async pruneDeviceGrants(db: Tx, familyIds: readonly string[]): Promise<void> {
    const families = [...new Set(familyIds)];
    const table = mailboxOauthDeviceCeremonies;
    for (let i = 0; i < families.length; i += GRANT_PRUNE_BATCH) {
      const chunk = families.slice(i, i + GRANT_PRUNE_BATCH);
      const ended = await db.select({ id: sessions.id, accountId: sessions.accountId })
        .from(sessions).where(and(inArray(sessions.familyId, chunk), isNotNull(sessions.revokedAt)));
      if (ended.length === 0) continue;

      // A family keeps the account it was minted in (a rotation never moves it), so these are at
      // most one account per family of the chunk.
      const accountsBySession = new Map(ended.map(({ id, accountId }) => [id, accountId]));
      const unusedMailboxGrant = and(
        eq(table.purpose, "mailbox"),
        isNull(table.consumedAt),
        inArray(table.accountId, [...new Set(accountsBySession.values())]),
      );
      const grants = await db.select({
        state: table.state, accountId: table.accountId, ciphertext: table.deviceCodeEnc, keyVersion: table.deviceCodeKeyVersion,
      }).from(table).where(unusedMailboxGrant);

      // The session identity is inside the sealed grant. Older or unreadable grants already fail
      // closed at poll time, as do grants whose session was revoked before this cleanup.
      const toDelete: string[] = [];
      for (const grant of grants) {
        try {
          const sealed = await this.deps.keyProvider.decrypt(grant.ciphertext, grant.keyVersion);
          const sessionId: unknown = JSON.parse(sealed)?.sessionId;
          if (typeof sessionId === "string" && accountsBySession.get(sessionId) === grant.accountId) {
            toDelete.push(grant.state);
          }
        } catch {
          // Retention will remove a grant whose session cannot be read.
        }
      }
      for (let j = 0; j < toDelete.length; j += GRANT_PRUNE_BATCH) {
        // scoped-by: unusedMailboxGrant limits accounts to those of the revoked sessions.
        await db.delete(table).where(and(
          unusedMailboxGrant,
          inArray(table.state, toDelete.slice(j, j + GRANT_PRUNE_BATCH)),
        ));
      }
    }
  }

  /**
   * The hosted prune, {@link pruneWakeRows}: the rows these families registered and the rows of their
   * sessions' devices, each in that session's OWN account (the door may resolve no session at all, so
   * the request's account can name nothing).
   */
  protected override async pruneWakeRegistrations(db: Tx, familyIds: readonly string[]): Promise<void> {
    await pruneWakeRows(db, familyIds);
  }

  /**
   * EVERY LIVE GRANT THAT CAN STILL MINT A SESSION FOR THIS USER, voided: the half of a take-back
   * that revoking sessions does not reach. A first step waiting for its factor, a desktop link
   * code, a desktop approval a browser confirmed, a device-pair code and an OAuth code not yet
   * exchanged each redeem into a fresh session (the pair code into a 400-day one) without asking
   * for the credential again, so a revoke that leaves them signs out whoever holds one only until
   * they spend it. Each is retired the way its own door retires it, and its redeem answers what a
   * spent or taken-back one gets. The caller's own grants go too: most rows record no minting
   * session, and a desktop link's or approval's, which do, must not narrow this. Left on purpose: an open
   * OAuth authorization request, which only the session that opened it can confirm (the revoke takes
   * that session); a mail-verification link, which mints no session for an account with a factor; an
   * invite-grant pairing token, which opens somebody else's new account and never a session of this one.
   *
   * Every revoke door runs it inside its transaction BEFORE its session claim and again AFTER it.
   * Before: every redeem burns its grant and writes its session in one transaction — both factor
   * verifies, the recovery code, the desktop link and approval claims, the OAuth exchange and the
   * pairing redeem — so a redeem holding its burn makes this wait, commits, and the claim then takes
   * the session it wrote; one that comes second waits on the row voided here and finds it spent.
   * After: every grant mint takes the user row first ({@link lockUserRow}), as the revoke does before
   * this, so no mint commits between the two, and a grant row any other writer committed before the
   * claim is taken here. The device-pair arm is the lifecycle's own, run first.
   */
  protected override async voidPendingGrants(db: Tx, userId: string, now: Date): Promise<void> {
    await super.voidPendingGrants(db, userId, now);
    await db.update(loginTokens).set({ consumedAt: now }).where(and(
      eq(loginTokens.userId, userId),
      or(inArray(loginTokens.purpose, ["login", DESKTOP_LINK_PURPOSE]), eq(loginTokens.purpose, PASSWORD_RESET_PURPOSE)),
      isNull(loginTokens.consumedAt),
      gt(loginTokens.expiresAt, now),
    ));
    // "Not me" kills an approval with `revoked_at`; the desktop's claim then reads it as declined.
    await db.update(loginTokens).set({ revokedAt: now }).where(and(
      eq(loginTokens.userId, userId),
      eq(loginTokens.purpose, DESKTOP_APPROVAL_PURPOSE),
      isNotNull(loginTokens.approvedAt),
      isNull(loginTokens.consumedAt),
      isNull(loginTokens.revokedAt),
      gt(loginTokens.expiresAt, now),
    ));
    // DELETED, not marked consumed: the exchange reads a consumed code as a replay and withdraws
    // what it issued, and a code voided here issued nothing. A spent code stays for that check.
    await db.delete(oauthAuthCodes).where(and(
      eq(oauthAuthCodes.userId, userId),
      isNull(oauthAuthCodes.consumedAt),
      gt(oauthAuthCodes.expiresAt, now),
    ));
  }

}

/**
 * One four-digit group of a recovery code. `randomInt`, NOT `Math.random()`, which stood here: a
 * recovery code stands in for the whole second factor, so the generator must be the cryptographic
 * one — `Math.random()` is a plain PRNG whose internal state is recoverable from a run of
 * outputs, and every group of every code a process issues comes from that one state: "unguessable
 * until somebody has seen enough of it". The range is unchanged (`randomInt(1000, 10000)`,
 * uniform over 1000-9999). Codes are stored as hashes, so nothing already issued is affected —
 * only where the next code's bits come from changes.
 */
function rand4(): string {
  return randomInt(1000, 10000).toString();
}
function numOrNull(v: bigint | null): number | null {
  return v == null ? null : Number(v);
}

export function makeAuthService(deps: AuthDeps): AuthService {
  return new AuthService(deps);
}
