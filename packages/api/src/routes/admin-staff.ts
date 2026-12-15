import { randomUUID } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import {
  staffSessions, staffUsers, staffAuditLog, staffRoleGrants, authThrottle, STAFF_ROLES,
} from "@trafficflow/db/cloud";
import { carryBinding, type Tx } from "@trafficflow/db";
import {
  scryptHasher, generateToken, hashToken, throttleKeysFor, addressUnitOf,
  newTotpSecret, totpUri, verifyTotp, isUuid, AUDIT_PATH_RE,
  STAFF_STEP_UP_WINDOW_SECONDS,
  type StaffAssertionAnswer, type StaffAuditAction, type StaffMember, type StaffRole,
} from "@trafficflow/services";
import { secretMatches, presentsSecret, secretRouteJson as json } from "../secret-auth.js";
import {
  queryHmacOf, recordStaffEvents, adoptRequestId, rolesAdmit, staffDb, StaffAuditWriteError,
  type StaffActor, type StaffEventInput,
} from "../staff-audit.js";
import {
  mintStaffAssertion, newJti, requestDigest, STAFF_ASSERTION_ISSUER,
  STAFF_ASSERTION_MAX_REQUESTS, STAFF_ASSERTION_READ_TTL_SECONDS, STAFF_ASSERTION_WRITE_TTL_SECONDS,
  type StaffAssertionClaims, type StaffAssertionTier,
} from "../staff-assertion.js";
import { verifiedClientIp } from "@trafficflow/core/adapters/http-host";
import { clientIp } from "../context.js";
import type { ApiDeps } from "../deps.js";
import type { Handler, Route } from "../router.js";

/**
 * `POST /admin/staff/*` — the login wall behind the login wall. `ADMIN_GATE_SECRET` hides that
 * the console exists (it stays — a login form is an advertisement); this — email, password, TOTP
 * — says who. Not `AuthService`: a session that can read mail and one that can suspend an account
 * must come from different tables verified by different code, or one bug is both; this reuses the
 * primitives (`scryptHasher`, the TOTP module, `generateToken`/`hashToken`, `auth_throttle`) and
 * none of the service. Runs at the staff door (`staffDb`): the blind role holds nothing on
 * `staff_users`. A failed sign-in reveals the fact, never the factor: all three failures answer
 * 401 `invalid`, and the unknown-email path runs a full scrypt against a decoy hash.
 */

/* ── the shapes the console reads ──────────────────────────────────────────────────────── */

export type StaffSignInResult =
  /** Password (and TOTP, when enrolled) accepted. `token` goes in a host-only cookie. */
  | { ok: true; status: "signed_in"; token: string; email: string; expiresAt: string }
  /** Password accepted; this operator has no activated authenticator yet. */
  | { ok: false; status: "enrollment_required"; enrollToken: string }
  /** Password accepted, authenticator enrolled, no code supplied yet. */
  | { ok: false; status: "totp_required" }
  /** Anything wrong, anywhere. Deliberately one shape. */
  | { ok: false; status: "invalid" }
  | { ok: false; status: "throttled"; retryAfterSeconds: number };

/* ── policy ────────────────────────────────────────────────────────────────────────────── */

/** A staff session is a working day, not a fortnight. A stolen laptop is the threat. */
const SESSION_TTL_SECONDS = 12 * 60 * 60;
/**
 * The enrolment token is unprivileged — it can only reach the two enrolment routes — but it is
 * minted from a password alone, so it is short. Long enough to photograph a QR and type six
 * digits; not long enough to leave lying around.
 */
const ENROLL_TTL_SECONDS = 10 * 60;
/** TOTP skew tolerance, in 30s steps. One step each way is the standard, and enough. */
const TOTP_WINDOW = 1;
const TOTP_STEP_MS = 30_000;
/**
 * How long a BEGUN enrolment stays confirmable (cloud 0036). Long enough to photograph a QR and
 * type six digits; short enough that a pending secret from last month is not a credential this
 * deployment still offers to promote.
 */
const PENDING_ENROLLMENT_TTL_SECONDS = 15 * 60;

/** Failures allowed inside the window before the key locks. */
const THROTTLE_MAX_FAILURES = 5;
const staffLimit = (key: string) => key.startsWith("staff:email:") ? 30 : THROTTLE_MAX_FAILURES;
/** How long a locked key stays locked. */
const THROTTLE_LOCK_SECONDS = 15 * 60;
/** Failures older than this are forgotten — a typo last Tuesday is not evidence. */
const THROTTLE_WINDOW_SECONDS = 15 * 60;

/**
 * A scrypt hash of a value nobody knows, verified against when the email is unknown.
 *
 * `scryptHasher.verify` returns false for a malformed hash WITHOUT doing any work, so a
 * literal like `"decoy"` would defeat the purpose entirely — the unknown-email path would
 * return in microseconds and the timing would answer the question the 401 refuses to. This is
 * a real hash of a real random string, computed once per process at first use.
 */
let decoyHash: string | null = null;
async function decoy(): Promise<string> {
  decoyHash ??= await scryptHasher.hash(generateToken(32));
  return decoyHash;
}

/* ── the throttle ──────────────────────────────────────────────────────────────────────── */

/**
 * `auth_throttle` again, with a `staff:` prefix — the same table, window and lock the product's
 * own login uses.
 *
 * A SECOND throttle implementation for the same job is how two things that are supposed to
 * behave identically stop doing so, so this reuses the row shape rather than the code path
 * (the service's version is bound to `users`). The prefixes are `staff:email:<keyed hash>` and
 * `staff:ip:<keyed hash>` — both are the deployment's keyed hash (`throttle-keys.ts`), because an
 * operations table is not a place to accumulate who signed in or where they were working from.
 */
type ThrottleVerdict = { locked: true; retryAfterSeconds: number } | { locked: false; windowStartedAt: Date };
type StaffReservation = { key: string; windowStartedAt: Date };

/**
 * Count one attempt and decide, in one statement — the admission gate, replacing a check-then-act
 * pair under which simultaneous requests all read "unlocked" (`AuthService.throttleReserve` is
 * the same fix for the customer login). The arms, in order: a live lock refuses without counting
 * (counting lets an attacker slide `locked_until` forward forever); a served lock and a rolled
 * window restart at 1; otherwise increment. The lock is installed only by the attempt that
 * exceeds the policy — reaching exactly `THROTTLE_MAX_FAILURES` is admitted, and {@link
 * throttleFail} installs the lock after the attempt failed, which stops a correct credential on
 * the last permitted attempt from locking the account. ISO strings in every raw fragment.
 */
async function throttleReserve(
  db: ApiDeps["db"], key: string, now: Date,
): Promise<ThrottleVerdict> {
  const floorIso = new Date(now.getTime() - THROTTLE_WINDOW_SECONDS * 1000).toISOString();
  const nowIso = now.toISOString();
  const lockIso = new Date(now.getTime() + THROTTLE_LOCK_SECONDS * 1000).toISOString();
  const live = sql`(${authThrottle.lockedUntil} is not null and ${authThrottle.lockedUntil} > ${nowIso}::timestamptz)`;
  const served = sql`(${authThrottle.lockedUntil} is not null and ${authThrottle.lockedUntil} <= ${nowIso}::timestamptz)`;
  const rolled = sql`${authThrottle.windowStartedAt} < ${floorIso}::timestamptz`;
  const next = sql`case when ${live} then ${authThrottle.failures}
                        when ${served} then 1
                        when ${rolled} then 1
                        else ${authThrottle.failures} + 1 end`;

  const [row] = await db.insert(authThrottle)
    .values({ key, failures: 1, windowStartedAt: now, updatedAt: now })
    .onConflictDoUpdate({
      target: authThrottle.key,
      set: {
        failures: next,
        windowStartedAt: sql`case when ${live} then ${authThrottle.windowStartedAt}
                                  when ${served} then ${nowIso}::timestamptz
                                  when ${rolled} then ${nowIso}::timestamptz
                                  else ${authThrottle.windowStartedAt} end`,
        lockedUntil: sql`case when ${live} then ${authThrottle.lockedUntil}
                              when (${next}) > ${staffLimit(key)} then ${lockIso}::timestamptz
                              when ${served} then null
                              when ${rolled} then null
                              else ${authThrottle.lockedUntil} end`,
        updatedAt: now,
      },
    })
    // No projection: this handle's builder types `returning()` with no arguments, so the whole
    // row comes back and the two columns are read off it.
    .returning();

  // No row can only mean the write did not happen, and "we could not count this attempt" must
  // REFUSE rather than admit — `ip-throttle.ts:77-80` makes the same call.
  if (!row) return { locked: true, retryAfterSeconds: THROTTLE_LOCK_SECONDS };
  const remaining = row.lockedUntil ? (row.lockedUntil.getTime() - now.getTime()) / 1000 : 0;
  if (remaining > 0) return { locked: true, retryAfterSeconds: Math.ceil(remaining) };
  // The floor beneath the statement, for a lock window of zero.
  if (row.failures > staffLimit(key)) {
    return { locked: true, retryAfterSeconds: THROTTLE_LOCK_SECONDS };
  }
  return { locked: false, windowStartedAt: row.windowStartedAt };
}

/**
 * Install the lock if the attempt {@link throttleReserve} already counted has now FAILED.
 *
 * It does NOT increment — the reservation did that, and counting twice would halve the budget.
 * The threshold comparison is made server-side against the row's own column, so two concurrent
 * failures cannot disagree about whether the line was crossed, and a live lock is left as it is
 * rather than extended.
 */
async function throttleFail(db: ApiDeps["db"], key: string, now: Date): Promise<boolean> {
  // ISO strings in the raw fragments, never `Date`s: postgres-js serializes a raw-template
  // parameter against the type Postgres describes for `$n` in `$n::timestamptz` — TEXT — and
  // hands a `Date` to `Buffer.byteLength`, which throws. Every failed sign-in then answered 503
  // `admin_staff_failed` instead of 401 `invalid`: the refusal was correct and the response was a
  // server error. Green on PGlite through all 18 tests, red only against live Postgres. The fix
  // is the builder plus ISO strings, as `reserveIpSlot` already does.
  const nowIso = now.toISOString();
  const lockIso = new Date(now.getTime() + THROTTLE_LOCK_SECONDS * 1000).toISOString();

  const [row] = await db.update(authThrottle)
    .set({
      lockedUntil: sql`case
        when ${authThrottle.lockedUntil} is not null and ${authThrottle.lockedUntil} > ${nowIso}::timestamptz
          then ${authThrottle.lockedUntil}
        when ${authThrottle.failures} >= ${staffLimit(key)} then ${lockIso}::timestamptz
        else ${authThrottle.lockedUntil} end`,
      updatedAt: now,
    })
    .where(eq(authThrottle.key, key)).returning();
  return !!row?.lockedUntil;
}

/** A clean sign-in forgets the failures. Otherwise yesterday's typos lock out today. */
async function throttleClear(db: ApiDeps["db"], key: string): Promise<void> {
  await db.delete(authThrottle).where(eq(authThrottle.key, key));
}

/**
 * Give back the attempt this request reserved, because the PASSWORD was right and the request is
 * being asked to come back with more.
 *
 * Without it the console's own two-call sign-in — `{email,password}` for `totp_required`, then
 * `{email,password,code}` — would spend two of five attempts every time an operator signs in, so
 * the second clean sign-in of the day would lock the account. A decrement and not a
 * {@link throttleClear}: clearing on a correct password would let somebody holding the password
 * but not the phone wipe the TOTP failures between guesses.
 */
async function throttleRefund(db: ApiDeps["db"], reservation: StaffReservation, now: Date, preserveLock = false): Promise<void> {
  const back = sql`greatest(${authThrottle.failures} - 1, 0)`;
  await db.update(authThrottle)
    .set({
      failures: back,
      ...(preserveLock ? {} : {
        lockedUntil: sql`case when (${back}) >= ${staffLimit(reservation.key)} then ${authThrottle.lockedUntil} else null end`,
      }),
      updatedAt: now,
    })
    .where(and(eq(authThrottle.key, reservation.key), eq(authThrottle.windowStartedAt, reservation.windowStartedAt)));
}

/**
 * The caller, as a keyed hash of the TRUSTED client IP (`clientIp`: the platform's own header or
 * the last forwarded hop). The first `x-forwarded-for` hop is whatever the caller wrote, so keying
 * on it minted a fresh bucket per request; `x-real-ip` is an ordinary header here.
 */
function ipKey(req: Request, deps: ApiDeps): string {
  const signed = verifiedClientIp(req.headers.get("x-ohmail-staff-client-ip"), deps.admin?.clientIpSecret, deps.now().getTime());
  const ip = signed || clientIp(req);
  return `staff:ip:${throttleKeysFor(deps.keyProvider).client(addressUnitOf(ip) || ip)}`;
}

/** The typed address, as a keyed hash — never stored as typed (`throttle-keys.ts`). */
const emailKey = (email: string, deps: ApiDeps): string =>
  `staff:email:${throttleKeysFor(deps.keyProvider).address(email)}`;

const factorKeyFor = (id: string, deps: ApiDeps) => `staff:totp:${throttleKeysFor(deps.keyProvider).staffFactor(id)}`;

function reserveStaffPassword(deps: ApiDeps, req: Request, email: string, now: Date) {
  const client = ipKey(req, deps);
  const address = emailKey(email, deps);
  const pair = `staff:pw:${address.slice("staff:email:".length)}:${client.slice("staff:ip:".length)}`;
  return reserveStaffKeys(deps, [client, pair, address], now);
}

function reserveStaffFactor(deps: ApiDeps, req: Request, who: StaffIdentity, now: Date) {
  return reserveStaffKeys(deps, [factorKeyFor(who.staffId, deps), ipKey(req, deps)], now);
}

async function refundStaff(deps: ApiDeps, slots: StaffReservation[], now: Date) {
  for (const slot of slots) await throttleRefund(staffDb(deps), slot, now);
}

async function failedFactor(deps: ApiDeps, who: StaffIdentity, reservations: StaffReservation[], now: Date) {
  const door = staffDb(deps);
  for (const { key } of reservations) {
    if (await throttleFail(door, key, now) && key === factorKeyFor(who.staffId, deps)) {
      await door.update(staffSessions).set({ revokedAt: now })
        .where(and(eq(staffSessions.id, who.sessionId), eq(staffSessions.staffUserId, who.staffId), isNull(staffSessions.revokedAt)));
    }
  }
}

async function reserveStaffKeys(deps: ApiDeps, keys: string[], now: Date): Promise<
  { reservations: StaffReservation[] } | { status: 429; body: Extract<StaffSignInResult, { status: "throttled" }> }
> {
  const door = staffDb(deps);
  const reservations: StaffReservation[] = [];
  for (const key of keys) {
    const verdict = await throttleReserve(door, key, now);
    if (verdict.locked) {
      for (const reservation of reservations) await throttleRefund(door, reservation, now, true);
      return { status: 429, body: { ok: false, status: "throttled", retryAfterSeconds: verdict.retryAfterSeconds } };
    }
    reservations.push({ key, windowStartedAt: verdict.windowStartedAt });
  }
  return { reservations };
}

/* ── enrolment tokens ──────────────────────────────────────────────────────────────────── */

/**
 * The token that stands between "your password is right" and "your authenticator is set up". The
 * obvious implementation — a short-lived `staff_sessions` row with a flag keeping it out of the
 * authorised set — was rejected: it puts a not-quite-session in the table every authorised path
 * queries, surviving exactly as long as every path remembers the filter. An enrolment token is
 * not a session and has no row: an HMAC over the staff id, enrollment generation and expiry, signed with the
 * deployment's enrolment subkey, authorising exactly two routes. Nothing that reads `staff_sessions`
 * can be tricked into treating one as a login, because there is no row to find.
 */
type BootstrapAuthority = { staffId: string; generation: string; expiresAt: number };

async function signEnrollToken(secret: string, { staffId, generation, expiresAt }: BootstrapAuthority): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const mac = await crypto.subtle.sign(
    "HMAC", key, new TextEncoder().encode(`ohmail-staff-enroll:v2:${staffId}:${generation}:${expiresAt}`),
  );
  return `${staffId}.${generation}.${expiresAt}.${Array.from(new Uint8Array(mac))
    .map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

async function readEnrollToken(
  secret: string, token: string | undefined, now: Date,
): Promise<BootstrapAuthority | null> {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 4) return null;
  const [staffId, generation, expiresRaw] = parts as [string, string, string, string];
  const expiresAt = Number(expiresRaw);
  if (!isUuid(staffId) || !isUuid(generation) || !Number.isSafeInteger(expiresAt) || expiresAt * 1000 <= now.getTime()) return null;
  const authority = { staffId, generation, expiresAt };
  const expected = await signEnrollToken(secret, authority);
  // Constant-time over the whole token, so neither the id nor the MAC leaks through timing.
  if (!timingSafeEqualStr(expected, token)) return null;
  return authority;
}

/** Length-invariant compare; the edge runtime has no `crypto.timingSafeEqual`. */
function timingSafeEqualStr(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const left = enc.encode(a);
  const right = enc.encode(b);
  let diff = left.length ^ right.length;
  const max = Math.max(left.length, right.length);
  for (let i = 0; i < max; i += 1) diff |= (left[i] ?? 0) ^ (right[i] ?? 0);
  return diff === 0;
}

/* ── sessions ──────────────────────────────────────────────────────────────────────────── */

/**
 * Mint a session: a 32-byte opaque token to the caller, its SHA-256 to the table.
 *
 * The plaintext exists in exactly two places — the response, and the operator's cookie jar. A
 * database dump, or a read-only injection anywhere in the product, yields digests.
 */
async function mintSession(
  db: Tx, staffId: string, now: Date,
): Promise<{ token: string; expiresAt: Date; sessionId: string }> {
  const token = generateToken(32);
  const expiresAt = new Date(now.getTime() + SESSION_TTL_SECONDS * 1000);
  const sessionId = randomUUID();
  // `lastTwofaAt: now` and not a default: every path that reaches here has just verified a TOTP
  // code, so the stamp is a fact this call knows rather than one the column guesses.
  await db.insert(staffSessions).values({
    id: sessionId, staffUserId: staffId, tokenHash: hashToken(token), expiresAt, createdAt: now, lastTwofaAt: now,
  });
  return { token, expiresAt, sessionId };
}

/**
 * Mint a session and record the sign-in in ONE transaction: a sign-in the audit cannot record
 * hands out no token.
 */
async function mintAuditedSession(
  door: ReturnType<typeof staffDb>, tx: Tx, user: { id: string; email: string }, now: Date, requestId: string,
): Promise<{ token: string; expiresAt: Date }> {
  const minted = await mintSession(tx, user.id, now);
  const roles = await liveRolesOf(tx, user.id);
  await recordStaffEvents(carryBinding(door, tx), [{
    requestId, at: now, action: "staff.signin", outcome: "ok",
    actor: { staffId: user.id, sessionId: minted.sessionId, email: user.email, roles },
  }]);
  return { token: minted.token, expiresAt: minted.expiresAt };
}

export interface StaffIdentity {
  staffId: string;
  /** The `staff_sessions` row this request presented. */
  sessionId: string;
  email: string;
  /** When this session's holder last proved a second factor — `staff_sessions.last_twofa_at`. */
  lastTwofaAt: Date;
  /** Read from `staff_role_grants` on every resolution (`revoked_at IS NULL`), never cached. */
  roles: StaffRole[];
}

/** The live roles of one staff member, in `STAFF_ROLES` order. A revocation counts at once. */
export async function liveRolesOf(db: Pick<Tx, "select">, staffId: string, hold = false): Promise<StaffRole[]> {
  const query = db.select({ role: staffRoleGrants.role }).from(staffRoleGrants)
    .where(and(eq(staffRoleGrants.staffUserId, staffId), isNull(staffRoleGrants.revokedAt)));
  // Match the role writer's lock order by holding `owner` grants first.
  const rows = await (hold ? query.orderBy(sql`${staffRoleGrants.role} <> 'owner'`, staffRoleGrants.role).for("share") : query);
  const held = new Set(rows.map((r) => r.role));
  return STAFF_ROLES.filter((r) => held.has(r));
}

/** How many staff logins one list answers; the staff are a handful, so reaching it says so. */
export const STAFF_LIST_MAX = 200;

/**
 * Every staff login with its live roles, its newest session and whether an authenticator is
 * enrolled — on the runtime connection, because the blind role holds no grant on these tables.
 * Each column is named: never a hash, a sealed secret or a pending enrolment.
 */
export async function listStaffMembers(db: ApiDeps["db"]): Promise<{ staff: StaffMember[]; truncated: boolean }> {
  // Nested fragments, so their columns stay qualified: a single-table select strips the table
  // name from a field's top-level columns, and `"staff_user_id" = "id"` would bind inside.
  const liveRoles = sql`array(select ${staffRoleGrants.role} from ${staffRoleGrants}
    where ${staffRoleGrants.staffUserId} = ${staffUsers.id} and ${staffRoleGrants.revokedAt} is null)`;
  const newestSession = sql`(select max(${staffSessions.createdAt}) from ${staffSessions}
    where ${staffSessions.staffUserId} = ${staffUsers.id})`;
  const rows = await db
    .select({
      id: staffUsers.id, email: staffUsers.email, authenticator: staffUsers.totpActivated,
      roles: sql<string[] | null>`${liveRoles}`,
      lastSignInAt: sql<string | null>`${newestSession}`,
    })
    .from(staffUsers)
    .orderBy(staffUsers.email)
    .limit(STAFF_LIST_MAX + 1);
  const staff = rows.slice(0, STAFF_LIST_MAX).map((r): StaffMember => {
    const held = new Set(r.roles ?? []);
    return {
      staffId: r.id, email: r.email, roles: STAFF_ROLES.filter((x) => held.has(x)),
      lastSignInAt: r.lastSignInAt === null ? null : new Date(r.lastSignInAt).toISOString(),
      authenticator: r.authenticator === true,
    };
  });
  return { staff, truncated: rows.length > STAFF_LIST_MAX };
}

/** The staff member a resolved session names, as the audit records them. */
export const actorOf = (who: StaffIdentity): StaffActor =>
  ({ staffId: who.staffId, sessionId: who.sessionId, email: who.email, roles: who.roles });

/**
 * THE ONE READ of a staff write's session token. `withStaffStepUp` judges the token it finds at
 * `body.sessionToken`; a handler reading the token anywhere else (a header, another field) would
 * still demand a live session while silently skipping the step-up recency check. So the spelling
 * lives here alone, the middleware and every step-up-carrying handler call this, and the census
 * (`staff-token-one-door-census.test.ts`) refuses a second read or a header-fed resolution.
 */
export function staffTokenOf(body: Record<string, unknown>): string | undefined {
  const t = body.sessionToken;
  return typeof t === "string" && t ? t : undefined;
}

/**
 * Resolve a presented session token to the person it names, or null. `expires_at` is checked
 * here, in the query, against the request's clock — never against the cookie's `Max-Age`, an
 * attribute the client controls and can strip. `revoked_at` likewise: a sign-out takes effect on
 * the next request, not the next expiry. Exported because the write routes are required to call
 * it — requiring them to call this one is what keeps "the URL-key cookie alone authorises no
 * write" a property of one function rather than of five handlers' discipline.
 */
export async function resolveStaffSession(
  db: ApiDeps["db"], token: string | undefined, now: Date,
): Promise<StaffIdentity | null> {
  if (!token || token.length < 16) return null;
  // The live roles ride the same statement: one read per request, never a cached grant.
  const [row] = await db
    .select({
      id: staffUsers.id, email: staffUsers.email, sessionId: staffSessions.id,
      expiresAt: staffSessions.expiresAt, lastTwofaAt: staffSessions.lastTwofaAt,
      roles: sql<string[] | null>`array(select ${staffRoleGrants.role} from ${staffRoleGrants}
        where ${staffRoleGrants.staffUserId} = ${staffUsers.id} and ${staffRoleGrants.revokedAt} is null)`,
    })
    .from(staffSessions)
    .innerJoin(staffUsers, eq(staffUsers.id, staffSessions.staffUserId))
    .where(and(eq(staffSessions.tokenHash, hashToken(token)), isNull(staffSessions.revokedAt)))
    .limit(1);
  if (!row) return null;
  if (row.expiresAt.getTime() <= now.getTime()) return null;
  const held = new Set(row.roles ?? []);
  const roles = STAFF_ROLES.filter((r) => held.has(r));
  return { staffId: row.id, sessionId: row.sessionId, email: row.email, lastTwofaAt: row.lastTwofaAt, roles };
}

type StaffUser = typeof staffUsers.$inferSelect;

async function lockStaffUser(tx: Tx, staffId: string): Promise<StaffUser | undefined> {
  return (await tx.select().from(staffUsers).where(eq(staffUsers.id, staffId)).limit(1).for("no key update"))[0];
}

async function lockStaffSession(tx: Tx, who: StaffIdentity, clock: ApiDeps["now"]) {
  const [session] = await tx.select().from(staffSessions).where(and(
    eq(staffSessions.id, who.sessionId), eq(staffSessions.staffUserId, who.staffId),
  )).limit(1).for("update");
  if (!session || session.revokedAt || session.expiresAt.getTime() <= clock().getTime()) return null;
  return session;
}

type StaffTotpProof = { user: StaffUser; step: bigint };

function freshStaffTotpStep(step: number, now: Date): boolean {
  return Math.abs(step - Math.floor(now.getTime() / TOTP_STEP_MS)) <= TOTP_WINDOW;
}

async function verifyStaffTotp(
  deps: ApiDeps, user: StaffUser | undefined, code: string, now: Date,
): Promise<StaffTotpProof | "invalid" | "used" | "no_enrollment"> {
  if (!user?.totpActivated || !user.totpSecretEnc || user.totpKeyVersion === null) return "no_enrollment";
  if (!/^\d{6}$/.test(code)) return "invalid";
  const totpSecret = await deps.keyProvider.decrypt(user.totpSecretEnc, user.totpKeyVersion);
  const v = verifyTotp({
    secret: totpSecret, token: code, now, window: TOTP_WINDOW,
    afterStep: null,
  });
  if (!v.valid) return "invalid";
  const step = BigInt(v.timeStep!);
  return user.totpLastConsumedStep !== null && user.totpLastConsumedStep >= step ? "used" : { user, step };
}

async function readStaffTotp(deps: ApiDeps, staffId: string, code: string, now: Date) {
  const [user] = await staffDb(deps).select().from(staffUsers).where(eq(staffUsers.id, staffId)).limit(1);
  return verifyStaffTotp(deps, user, code, now);
}

/** Advance only the authenticator that was verified, while holding its staff row. */
async function advanceStaffTotp(tx: Tx, current: StaffUser, proof: StaffTotpProof, now: Date, signIn = false): Promise<boolean> {
  const { user, step } = proof;
  if (!freshStaffTotpStep(Number(step), now)
    || !current.totpActivated || current.enrollmentGeneration !== user.enrollmentGeneration
    || current.totpSecretEnc !== user.totpSecretEnc || current.totpKeyVersion !== user.totpKeyVersion
    || (current.totpLastConsumedStep !== null && current.totpLastConsumedStep >= step)) return false;
  await tx.update(staffUsers).set({
    totpLastConsumedStep: step, updatedAt: now, ...(signIn ? { lastLoginAt: now } : {}),
  }).where(eq(staffUsers.id, current.id));
  return true;
}

async function stampStaffSession(tx: Tx, sessionId: string, now: Date): Promise<void> {
  const [stamped] = await tx.update(staffSessions).set({ lastTwofaAt: now })
    .where(eq(staffSessions.id, sessionId)).returning({ id: staffSessions.id });
  if (!stamped) throw new Error("locked staff session disappeared");
}

/**
 * The sign-out's record, and nothing else's: a sign-out removes access, and removing access never
 * waits on its row. Every other staff act, a refusal included, answers only once its row is
 * written; a failed write throws {@link StaffAuditWriteError} and the wrapper answers
 * `503 audit_failed`.
 */
async function recordSignOut(deps: ApiDeps, event: StaffEventInput): Promise<void> {
  try {
    await recordStaffEvents(staffDb(deps), [event]);
  } catch (err) {
    deps.logger?.child({ route: "/admin/staff" }).error("staff_audit_failed", { err, action: event.action });
  }
}

/* ── the routes ────────────────────────────────────────────────────────────────────────── */

/**
 * Recovery requires its own credential. Every other action uses the staff proxy credential.
 *
 * There is deliberately NO injectable session verifier with a permissive default. A wrapper
 * whose auth can be defaulted away by a test harness is this codebase's named failure shape;
 * the only way to be authorised here is to present the secret.
 */
function staffRoute(name: string, run: (body: Record<string, unknown>, deps: ApiDeps, req: Request) => Promise<{ status: number; body: unknown }>): Handler {
  return async (req, deps) => {
    const cfg = deps.admin;
    const log = deps.logger?.child({ route: `/admin/staff/${name}` });
    if (!cfg || cfg.secret.trim().length === 0) return json(404, { error: { code: "not_found" } });
    // Recovery also needs its own credential (see {@link totpReset}): absent or invalid, the same refusal.
    const recovery = cfg.recoverySecret;
    const ready = !!recovery && recovery.length >= 32 && recovery !== cfg.secret && recovery !== cfg.clientIpSecret;
    const recovered = run !== totpReset || (ready && secretMatches(req.headers.get("x-ohmail-staff-recovery") ?? "", recovery));
    if (!presentsSecret(req, cfg.secret) || !recovered) {
      log?.warn("admin_staff_unauthorized", {});
      return json(401, { error: { code: "unauthorized" } });
    }
    let body: Record<string, unknown>;
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      return json(400, { error: { code: "bad_request" } });
    }
    try {
      const out = await run(body ?? {}, deps, req);
      return json(out.status, out.body);
    } catch (err) {
      if (err instanceof StaffAuditWriteError) {
        log?.error("admin_audit_failed", { err: err.cause });
        return json(503, { error: { code: "audit_failed" } });
      }
      log?.error("admin_staff_failed", { err });
      return json(503, { error: { code: "admin_staff_failed" } });
    }
  };
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const normalizeEmail = (v: unknown): string => str(v).trim().toLowerCase().slice(0, 320);

/**
 * `POST /admin/staff/session` — the whole sign-in, in one round trip once enrolled.
 *
 * The console posts `{ email, password }` first. If an authenticator is enrolled it gets
 * `totp_required` and posts again with `code`; the password is re-verified on that second call
 * rather than carried in a token, because a "password was already checked" token is a
 * credential in its own right and this flow does not need one.
 */
async function signIn(
  body: Record<string, unknown>, deps: ApiDeps, req: Request,
): Promise<{ status: number; body: StaffSignInResult }> {
  const now = deps.now();
  const email = normalizeEmail(body.email);
  const password = str(body.password);
  const code = str(body.code).replace(/\s+/g, "");
  const secret = deps.keyProvider.deriveSubkey("ohmail-staff-enrollment").toString("hex");

  // Both keys, RESERVED before any work: an attacker who can rotate one must not get a fresh
  // budget by doing so, and — see {@link throttleReserve} — a reservation is what makes the
  // five-attempt window a bound on GUESSES rather than a bound on how fast one client can read a
  // row. This was a pure SELECT with the increment after the scrypt and the TOTP compare.
  const admission = await reserveStaffPassword(deps, req, email, now);
  if ("status" in admission) return admission;
  const { reservations } = admission;

  const [user] = email
    ? await staffDb(deps).select().from(staffUsers).where(eq(staffUsers.email, email)).limit(1)
    : [];

  // ALWAYS a full scrypt verify, even with no such row. See `decoy()`.
  const passwordOk = await scryptHasher.verify(password, user?.passwordHash ?? (await decoy()));

  const requestId = adoptRequestId(req, deps);
  // A failure is recorded against a staff member only when the address names one: the row's
  // `staff_user_id` is a key, and an unknown address is nobody to record.
  const failed = async (step: "password" | "totp"): Promise<void> => {
    if (!user) return;
    await recordStaffEvents(staffDb(deps), [{
      requestId, at: now, action: "staff.signin_failed", outcome: "refused", refusalCode: "invalid",
      actor: { staffId: user.id, sessionId: null, email: user.email, roles: await liveRolesOf(staffDb(deps) as unknown as Tx, user.id) },
      detail: { step },
    }]);
  };

  if (!user || !passwordOk) {
    for (const { key } of reservations) await throttleFail(staffDb(deps), key, now);
    await failed("password");
    return { status: 401, body: { ok: false, status: "invalid" } };
  }
  // The customer door's rule (`AuthService.rehashIfStale`): a verified password under an older
  // cost is written again, a compare-and-set on the old hash, best-effort.
  let verifiedHash = user.passwordHash;
  if (scryptHasher.needsRehash?.(user.passwordHash)) {
    try {
      const fresh = await scryptHasher.hash(password);
      const [updated] = await staffDb(deps).update(staffUsers).set({ passwordHash: fresh })
        .where(and(eq(staffUsers.id, user.id), eq(staffUsers.passwordHash, user.passwordHash))).returning();
      if (updated) verifiedHash = fresh;
    } catch {
      /* the stored hash still verifies; the next sign-in rehashes */
    }
  }

  // Password is right and there is no authenticator yet: hand out the short unprivileged
  // enrolment token. Note this is NOT a session and cannot be used as one — it is not a row.
  //
  // The reservation is REFUNDED on both of these "come back with more" answers: the console signs
  // in with two calls, so charging each of them would spend two of five attempts on every clean
  // sign-in. See {@link throttleRefund}.
  if (!user.totpActivated || !user.totpSecretEnc || user.totpKeyVersion === null) {
    const door = staffDb(deps);
    const enrollToken = await (door as unknown as Tx).transaction(async (tx) => {
      const current = await lockStaffUser(tx, user.id);
      if (!current || current.totpActivated || current.passwordHash !== verifiedHash
        || current.enrollmentGeneration !== user.enrollmentGeneration) return null;
      return signEnrollToken(secret, {
        staffId: user.id, generation: current.enrollmentGeneration,
        expiresAt: Math.floor(deps.now().getTime() / 1000) + ENROLL_TTL_SECONDS,
      });
    });
    for (const reservation of reservations) await throttleRefund(staffDb(deps), reservation, now);
    if (!enrollToken) return { status: 401, body: { ok: false, status: "invalid" } };
    return { status: 200, body: { ok: false, status: "enrollment_required", enrollToken } };
  }

  if (!code) {
    for (const reservation of reservations) await throttleRefund(staffDb(deps), reservation, now);
    return { status: 200, body: { ok: false, status: "totp_required" } };
  }

  const factor = await reserveStaffKeys(deps, [factorKeyFor(user.id, deps)], now);
  if ("status" in factor) {
    for (const slot of reservations) await throttleRefund(staffDb(deps), slot, now, true);
    return factor;
  }
  reservations.push(...factor.reservations);
  const proof = await verifyStaffTotp(deps, user, code, now);
  const door = staffDb(deps);
  const minted = typeof proof === "string" ? null : await (door as unknown as Tx).transaction(async (tx) => {
    const current = await lockStaffUser(tx, user.id);
    const at = deps.now();
    if (!current || current.passwordHash !== verifiedHash || !await advanceStaffTotp(tx, current, proof, at, true)) return null;
    return mintAuditedSession(door, tx, current, at, requestId);
  });
  if (!minted) {
    // A verified code may lose the race to consume its step. Refuse it without charging a guess.
    if (proof === "used" || typeof proof !== "string") await refundStaff(deps, reservations, now);
    else for (const { key } of reservations) await throttleFail(staffDb(deps), key, now);
    await failed("totp");
    return { status: 401, body: { ok: false, status: "invalid" } };
  }

  for (const { key } of reservations) await throttleClear(staffDb(deps), key);
  const { token, expiresAt } = minted;
  return {
    status: 200,
    body: { ok: true, status: "signed_in", token, email: user.email, expiresAt: expiresAt.toISOString() },
  };
}

/**
 * Who is asking to change the authenticator, and what did they prove? Both enrolment routes
 * accept a live enrolment token (minted from a correct password seconds earlier) or a live staff
 * session — and the session arm needed more: a session alone authorised replacing the
 * authenticator, so a stolen cookie could mint a fresh TOTP secret, confirm it, and re-mint
 * sessions before every expiry — permanent access, the operator locked out. The session arm now
 * costs a password, verified and throttled as in `signIn`. The console's sign-in screen only
 * uses the enrolment-token arm.
 */
type EnrollmentAuthority = BootstrapAuthority | { staffId: string; session: StaffIdentity; passwordHash: string };
const enrollmentRefused = { status: 401, body: { error: { code: "unauthorized" } } } as const;

async function authorizeEnrollment(
  body: Record<string, unknown>, deps: ApiDeps, req: Request, now: Date,
): Promise<{ authorized: EnrollmentAuthority } | { status: number; body: unknown }> {
  const secret = deps.keyProvider.deriveSubkey("ohmail-staff-enrollment").toString("hex");
  const fromToken = await readEnrollToken(secret, str(body.enrollToken) || undefined, now);
  if (fromToken) return { authorized: fromToken };

  const door = staffDb(deps);
  const session = await resolveStaffSession(door, staffTokenOf(body), now);
  if (!session || now.getTime() - session.lastTwofaAt.getTime() > STAFF_STEP_UP_WINDOW_SECONDS * 1000) return enrollmentRefused;
  const admission = await reserveStaffPassword(deps, req, session.email, now);
  if ("status" in admission) return admission;

  // RE-ASSERT THE PASSWORD. Always a full scrypt, against the decoy when the row has somehow
  // gone, so a wrong password and a vanished operator cost the same time.
  const [user] = await door.select().from(staffUsers)
    .where(eq(staffUsers.id, session.staffId)).limit(1);
  const ok = await scryptHasher.verify(str(body.password), user?.passwordHash ?? (await decoy()));
  if (!user || !ok) {
    for (const { key } of admission.reservations) await throttleFail(door, key, now);
    return enrollmentRefused;
  }
  for (const reservation of admission.reservations) await throttleRefund(door, reservation, now);
  return { authorized: { staffId: session.staffId, session, passwordHash: user.passwordHash } };
}

function admitsBootstrap(user: StaffUser, authority: BootstrapAuthority, now: Date): boolean {
  return !user.totpActivated && user.enrollmentGeneration === authority.generation
    && authority.expiresAt * 1000 > now.getTime();
}

async function lockEnrollmentAuthority(tx: Tx, authority: EnrollmentAuthority, clock: ApiDeps["now"]) {
  const user = await lockStaffUser(tx, authority.staffId);
  if (!user) return null;
  if ("session" in authority) {
    const live = await lockStaffSession(tx, authority.session, clock);
    return user.passwordHash === authority.passwordHash && live &&
      clock().getTime() - live.lastTwofaAt.getTime() <= STAFF_STEP_UP_WINDOW_SECONDS * 1000 ? user : null;
  }
  return admitsBootstrap(user, authority, clock()) ? user : null;
}

/**
 * `POST /admin/staff/totp/begin` — show the secret, once. Authorised by a live enrolment token
 * (first sign-in) or a live staff session plus the password (re-enrolment); see {@link
 * authorizeEnrollment} for why the password is not optional.
 *
 * IT WRITES THE PENDING PAIR AND NEVER THE LIVE ONE (cloud 0036). Writing `totp_secret_enc`
 * directly left `totp_activated` true over a secret nobody held whenever a second tab's begin
 * landed after a confirm and its response was lost. A second begin supersedes the pending pair
 * only; the authenticator in use keeps working until {@link totpConfirm} promotes a new one.
 */
async function totpBegin(
  body: Record<string, unknown>, deps: ApiDeps, req: Request,
): Promise<{ status: number; body: unknown }> {
  const now = deps.now();
  const admission = await authorizeEnrollment(body, deps, req, now);
  if ("status" in admission) return admission;

  const totpSecret = newTotpSecret();
  const { ciphertext, keyVersion } = await deps.keyProvider.encrypt(totpSecret);
  const user = await (staffDb(deps) as unknown as Tx).transaction(async (tx) => {
    const current = await lockEnrollmentAuthority(tx, admission.authorized, deps.now);
    if (!current) return null;
    const at = deps.now();
    await tx.update(staffUsers).set({
      totpPendingSecretEnc: ciphertext, totpPendingKeyVersion: keyVersion,
      totpPendingStartedAt: at, updatedAt: at,
    }).where(eq(staffUsers.id, current.id));
    return current;
  });
  if (!user) return enrollmentRefused;

  return {
    status: 200,
    body: {
      secret: totpSecret,
      otpauthUrl: totpUri({ issuer: "ohmail Admin", label: user.email, secret: totpSecret }),
    },
  };
}

/**
 * `POST /admin/staff/totp/confirm` — a code from the PENDING secret, then it counts. The
 * promotion is ONE statement (pending pair, activation and first consumed step together), and its
 * `where` pins the ciphertext this call verified, so a `begin` that superseded it makes the
 * promotion a no-op (409) instead of activating a secret this operator never saw.
 *
 * A session is minted only on the enrolment-token arm, where the operator holds none. A
 * session-authorised confirmation mints nothing: that would reset the 12-hour clock from the
 * credential presented, which is how a thief keeps a stolen cookie alive by re-enrolling.
 */
async function totpConfirm(
  body: Record<string, unknown>, deps: ApiDeps, req: Request,
): Promise<{ status: number; body: unknown }> {
  const now = deps.now();
  const code = str(body.code).replace(/\s+/g, "");
  const admission = await authorizeEnrollment(body, deps, req, now);
  if ("status" in admission) return admission;
  const { authorized } = admission;
  const staffId = authorized.staffId;

  const door = staffDb(deps);
  const [user] = await door.select().from(staffUsers).where(eq(staffUsers.id, staffId)).limit(1);
  if (!user || (!("session" in authorized) && !admitsBootstrap(user, authorized, deps.now()))) return enrollmentRefused;
  const pending = user.totpPendingSecretEnc;
  const pendingVersion = user.totpPendingKeyVersion;
  const pendingFresh = user.totpPendingStartedAt !== null
    && deps.now().getTime() - user.totpPendingStartedAt.getTime() <= PENDING_ENROLLMENT_TTL_SECONDS * 1000;
  if (!pending || pendingVersion === null || !pendingFresh) {
    return { status: 409, body: { error: { code: "no_enrollment" } } };
  }

  const factorKey = `${ipKey(req, deps)}:enrollment:${user.enrollmentGeneration}`;
  // RESERVED, not read — the same fix as `signIn`'s. A pure read in front of the TOTP compare
  // makes the six-digit code sprayable as wide as the caller's connection count. Enrollment
  // attempts have a budget for this enrollment so an in-flight confirmation cannot lock a later sign-in.
  const reservedAt = deps.now();
  const verdict = await throttleReserve(door, factorKey, reservedAt);
  if (verdict.locked) {
    return { status: 429, body: { ok: false, status: "throttled", retryAfterSeconds: verdict.retryAfterSeconds } };
  }

  const totpSecret = await deps.keyProvider.decrypt(pending, pendingVersion);
  const v = verifyTotp({ secret: totpSecret, token: code, now: reservedAt, window: TOTP_WINDOW, afterStep: null });
  const invalidCode = { status: 401, body: { ok: false, status: "invalid" } } as const;

  const outcome = await (door as unknown as Tx).transaction(async (tx) => {
    const current = await lockEnrollmentAuthority(tx, authorized, deps.now);
    if (!current) return enrollmentRefused;
    const at = deps.now();
    if (current.totpPendingSecretEnc !== pending || current.totpPendingKeyVersion !== pendingVersion
      || !current.totpPendingStartedAt || at.getTime() - current.totpPendingStartedAt.getTime() > PENDING_ENROLLMENT_TTL_SECONDS * 1000) {
      return { status: 409, body: { error: { code: "enrollment_superseded" } } };
    }
    if (!v.valid) return "invalid_code" as const;
    if (!freshStaffTotpStep(v.timeStep!, at)) return invalidCode;
    await tx.update(staffUsers).set({
      totpSecretEnc: pending, totpKeyVersion: pendingVersion,
      totpPendingSecretEnc: null, totpPendingKeyVersion: null, totpPendingStartedAt: null,
      totpActivated: true, totpLastConsumedStep: BigInt(v.timeStep!),
      enrollmentGeneration: randomUUID(), lastLoginAt: at, updatedAt: at,
    }).where(eq(staffUsers.id, staffId));
    if ("session" in authorized) {
      await tx.update(staffSessions).set({ revokedAt: at })
        .where(and(eq(staffSessions.staffUserId, staffId), isNull(staffSessions.revokedAt)));
      await tx.insert(staffAuditLog).values({
        staffUserId: staffId, action: "staff.totp.reenrolled", actor: staffId, note: "Authenticator replaced", createdAt: at,
      });
      return { status: 200, body: { ok: true, status: "reenrolled", email: current.email } };
    }
    const { token, expiresAt } = await mintAuditedSession(door, tx, current, at, adoptRequestId(req, deps));
    return { status: 200, body: { ok: true, status: "signed_in", token, email: current.email, expiresAt: expiresAt.toISOString() } };
  });
  if (outcome === "invalid_code") {
    await throttleFail(door, factorKey, reservedAt);
    return invalidCode;
  }
  if (outcome.status === 200) {
    await throttleClear(door, factorKey);
    await throttleClear(door, emailKey(user.email, deps));
    if ("session" in authorized) {
      try {
        await deps.admin?.notifyRecovery?.(user.email, deps.now());
      } catch {
        deps.logger?.error("staff_recovery_notice_unsent", {});
      }
    }
  } else {
    await throttleRefund(door, { key: factorKey, windowStartedAt: verdict.windowStartedAt }, deps.now(), true);
  }
  return outcome;
}

/**
 * `POST /admin/staff/whoami` — is this token live, and whose is it?
 *
 * The admin deployment holds no database, so this is how its middleware and its proxy learn
 * whether the cookie in front of them is a session. It answers from `staff_sessions` every
 * time: caching "yes" anywhere would reintroduce exactly the un-revocable credential the table
 * exists to avoid.
 */
async function whoami(
  body: Record<string, unknown>, deps: ApiDeps,
): Promise<{ status: number; body: unknown }> {
  const now = deps.now();
  const who = await resolveStaffSession(staffDb(deps), str(body.token) || undefined, now);
  // `stepUpWindowSeconds` travels with the identity so the console's sentences render from the
  // value the API enforces. It is a policy number and names nobody, so it is safe on a refusal
  // too — and the sign-in screen needs it before it holds a session.
  return who
    ? {
      status: 200,
      body: {
        ok: true,
        staffId: who.staffId,
        email: who.email,
        roles: who.roles,
        stepUpWindowSeconds: STAFF_STEP_UP_WINDOW_SECONDS,
        stepUpFresh: now.getTime() - who.lastTwofaAt.getTime() <= STAFF_STEP_UP_WINDOW_SECONDS * 1000,
      },
    }
    : { status: 401, body: { ok: false, stepUpWindowSeconds: STAFF_STEP_UP_WINDOW_SECONDS } };
}

/**
 * `POST /admin/staff/step-up` — prove the second factor again, without minting anything.
 *
 * A staff WRITE asks for a factor proved in the last {@link STAFF_STEP_UP_WINDOW_SECONDS}
 * seconds; this is the route that supplies one. It re-stamps `last_twofa_at` and touches nothing
 * else — no new token, `expires_at` untouched — so stepping up cannot extend a stolen cookie past
 * the twelve-hour cap. The code is single-use per timestep by the same compare-and-swap `signIn`
 * uses, the failure is throttled on the hashed IP, and nothing here can turn a session that is
 * not live into one.
 */
async function stepUp(
  body: Record<string, unknown>, deps: ApiDeps, req: Request,
): Promise<{ status: number; body: unknown }> {
  const now = deps.now();
  const token = str(body.token) || undefined;
  const code = str(body.code).replace(/\s+/g, "");
  const session = await resolveStaffSession(staffDb(deps), token, now);
  if (!session) return { status: 401, body: { ok: false, status: "signed_out" } };

  const admission = await reserveStaffFactor(deps, req, session, now);
  if ("status" in admission) return admission;

  const requestId = adoptRequestId(req, deps);
  const proof = await readStaffTotp(deps, session.staffId, code, now);
  if (proof === "no_enrollment") {
    await refundStaff(deps, admission.reservations, now);
    return { status: 409, body: { error: { code: "no_enrollment" } } };
  }
  const door = staffDb(deps);
  const outcome = typeof proof === "string" ? "invalid" : await (door as unknown as Tx).transaction(async (tx) => {
    const user = await lockStaffUser(tx, session.staffId);
    const live = await lockStaffSession(tx, session, deps.now);
    if (!user || !live) return "signed_out" as const;
    const at = deps.now();
    if (!await advanceStaffTotp(tx, user, proof, at)) return "invalid" as const;
    await stampStaffSession(tx, live.id, at);
    const roles = await liveRolesOf(tx, user.id);
    await recordStaffEvents(carryBinding(door, tx), [{
      requestId, at, action: "staff.stepup", outcome: "ok", actor: actorOf({ ...session, email: user.email, roles }),
    }]);
    return { at, email: user.email };
  });
  if (outcome === "signed_out") {
    await refundStaff(deps, admission.reservations, now);
    return { status: 401, body: { ok: false, status: "signed_out" } };
  }
  if (outcome === "invalid") {
    if (proof !== "invalid") await refundStaff(deps, admission.reservations, now);
    else await failedFactor(deps, session, admission.reservations, now);
    await recordStaffEvents(staffDb(deps), [{
      requestId, at: now, action: "staff.stepup_failed", outcome: "refused", refusalCode: "invalid",
      actor: actorOf(session),
    }]);
    return { status: 401, body: { ok: false, status: "invalid" } };
  }

  for (const { key } of admission.reservations) await throttleClear(door, key);

  return {
    status: 200,
    body: {
      ok: true,
      status: "stepped_up",
      email: outcome.email,
      stepUpWindowSeconds: STAFF_STEP_UP_WINDOW_SECONDS,
      freshUntil: new Date(outcome.at.getTime() + STAFF_STEP_UP_WINDOW_SECONDS * 1000).toISOString(),
    },
  };
}

/** A note or an operator name shorter than this is refused — the admin writes' own floor. */
const MIN_RESET_FIELD = 8;

/**
 * `POST /admin/staff/totp/reset` — THE RECOVERY, an operator command and deliberately not a
 * console button: a "disable 2FA" control would be a second door into the staff surface.
 *
 * Somebody whose authenticator is gone and whose session has expired cannot enrol a new one, and
 * the only way back used to be a database console. It needs the staff gateway credential and the deployment's separate
 * recovery credential, and it grants no access: the account returns to "not enrolled", so signing in still
 * costs the password and then a fresh enrolment. Live sessions are revoked in the same breath and
 * every run leaves a `staff_audit_log` row. The deployment's staff TOTP reset script is the
 * command.
 */
async function totpReset(
  body: Record<string, unknown>, deps: ApiDeps,
): Promise<{ status: number; body: unknown }> {
  const cfg = deps.admin!;
  const email = normalizeEmail(body.email);
  const operator = str(body.operator).trim();
  const note = str(body.note).trim();
  // A typed confirmation, because this is a destructive act run from a shell with the deployment
  // secret in the environment: a mis-fired command must not be able to clear anybody's factor.
  if (str(body.confirm).trim() !== "reset-second-factor") {
    return { status: 400, body: { error: { code: "confirm_required" } } };
  }
  if (operator.length < MIN_RESET_FIELD) return { status: 400, body: { error: { code: "operator_required" } } };
  if (note.length < MIN_RESET_FIELD) return { status: 400, body: { error: { code: "note_required" } } };
  if (!email) return { status: 400, body: { error: { code: "email_required" } } };

  const door = staffDb(deps);
  const result = await (door as unknown as Tx).transaction(async (tx) => {
    const [user] = await tx.select().from(staffUsers).where(eq(staffUsers.email, email)).limit(1).for("no key update");
    if (!user) return { status: 404, body: { error: { code: "staff_not_found" } } };
    const now = deps.now();
    await tx.update(staffUsers).set({
      totpSecretEnc: null, totpKeyVersion: null,
      totpPendingSecretEnc: null, totpPendingKeyVersion: null, totpPendingStartedAt: null,
      totpActivated: false, totpLastConsumedStep: null,
      enrollmentGeneration: randomUUID(), updatedAt: now,
    }).where(eq(staffUsers.id, user.id));
    const revoked = await tx.update(staffSessions).set({ revokedAt: now })
      .where(and(eq(staffSessions.staffUserId, user.id), isNull(staffSessions.revokedAt))).returning();
    await tx.insert(staffAuditLog).values({
      staffUserId: user.id, action: "staff.totp.reset", actor: operator, note, createdAt: now,
    });
    await recordStaffEvents(carryBinding(door, tx), [{
      requestId: randomUUID(), at: now, action: "staff.totp_reset", outcome: "ok",
      actor: { staffId: user.id, sessionId: null, email: `Recovery operator: ${operator.slice(0, 64)}`, roles: [] },
      detail: { sessionsRevoked: revoked.length },
    }]);
    return {
      status: 200,
      body: { ok: true, action: "staff.totp.reset", email: user.email, sessionsRevoked: revoked.length, at: now.toISOString() },
    };
  });
  if (result.body.ok) {
    try {
      await cfg.notifyRecovery?.(result.body.email, new Date(result.body.at));
    } catch {
      deps.logger?.error("staff_recovery_notice_unsent", {});
    }
  }
  return result;
}

/** `POST /admin/staff/sign-out` — revoke now, not at expiry. Idempotent. */
async function signOut(
  body: Record<string, unknown>, deps: ApiDeps, req: Request,
): Promise<{ status: number; body: unknown }> {
  const token = str(body.token);
  if (token) {
    const now = deps.now();
    const who = await resolveStaffSession(staffDb(deps), token, now);
    await staffDb(deps).update(staffSessions)
      .set({ revokedAt: now })
      .where(and(eq(staffSessions.tokenHash, hashToken(token)), isNull(staffSessions.revokedAt)));
    // After the revoke, and best-effort: a sign-out must never fail for want of its record.
    if (who) {
      await recordSignOut(deps, { requestId: adoptRequestId(req, deps), at: now, action: "staff.signout", outcome: "ok", actor: actorOf(who) });
    }
  }
  return { status: 200, body: { ok: true } };
}

/* ── the staff assertion mint ─────────────────────────────────────────────────────────── */

const AUDIENCE_RE = /^[a-z0-9][a-z0-9.-]{0,63}$/;
const BODY_SHA_RE = /^[0-9a-f]{64}$/;
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
type AssertMethod = (typeof METHODS)[number];

interface AssertRequest { method: AssertMethod; path: string; pathname: string; query: string; bodySha256: string }

/** One request of the mint's list, or null. The path's query is hashed, never recorded. */
function assertRequestOf(v: unknown): AssertRequest | null {
  if (!v || typeof v !== "object") return null;
  const r = v as Record<string, unknown>;
  const method = str(r.method).toUpperCase();
  const path = str(r.path);
  const bodySha256 = str(r.bodySha256).toLowerCase();
  if (!(METHODS as readonly string[]).includes(method) || !BODY_SHA_RE.test(bodySha256)) return null;
  if (path.length === 0 || path.length > 2048 || /[\s\u0000-\u001f\u007f]/.test(path)) return null;
  const q = path.indexOf("?");
  const pathname = q < 0 ? path : path.slice(0, q);
  if (!AUDIT_PATH_RE.test(pathname)) return null;
  return { method: method as AssertMethod, path, pathname, query: q < 0 ? "" : path.slice(q + 1), bodySha256 };
}

/**
 * `POST /admin/staff/assertion` — signed statements for another program, one per request, bound
 * to that request's method, path and body. `scope: "write"` needs a factor proved inside the
 * step-up window (tier 1) or a TOTP consumed by this call (tier 2); a read is tier 0. One
 * `assert.external` row per request is written before any assertion is returned.
 */
async function mintAssertions(
  body: Record<string, unknown>, deps: ApiDeps, req: Request,
): Promise<{ status: number; body: unknown }> {
  const now = deps.now();
  const who = await resolveStaffSession(staffDb(deps), staffTokenOf(body), now);
  if (!who) return { status: 401, body: { error: { code: "staff_session_required" } } };
  const key = deps.admin?.assertion ?? null;
  if (!key) return { status: 503, body: { error: { code: "assertion_unarmed" } } };

  // The console names the request id in the body: it is the id the other program's audit joins
  // on, so it wins over the header and becomes this request's id.
  const requestId = isUuid(body.requestId)
    ? (deps.requestId = body.requestId.toLowerCase())
    : adoptRequestId(req, deps);
  const audience = str(body.audience);
  const scope = str(body.scope);
  const list = Array.isArray(body.requests) ? body.requests.map(assertRequestOf) : [];
  const requests = list.filter((r): r is AssertRequest => r !== null);
  const secret = deps.admin!.secret;
  const rowsFor = (outcome: "ok" | "refused", refusalCode: string | null, tier: StaffAssertionTier, identity = who, at = now): StaffEventInput[] =>
    (requests.length > 0 ? requests : [null]).map((r, index): StaffEventInput => ({
      requestId, at, action: "assert.external" as StaffAuditAction, outcome, refusalCode,
      actor: actorOf(identity), audience: AUDIENCE_RE.test(audience) ? audience : null,
      queryHmac: r && r.query ? queryHmacOf(secret, r.query) : null,
      detail: r
        ? { method: r.method, path: r.pathname, scope: scope === "write" ? "write" : "read", tier, index }
        : undefined,
    }));
  const refuse = async (status: number, code: string): Promise<{ status: number; body: unknown }> => {
    await recordStaffEvents(staffDb(deps), [rowsFor("refused", code, 0)[0]!]);
    return { status, body: { error: { code } } };
  };

  if (!rolesAdmit(who.roles, "any")) return refuse(403, "role_required");
  if (!AUDIENCE_RE.test(audience)) return refuse(400, "audience_invalid");
  if (scope !== "read" && scope !== "write") return refuse(400, "scope_invalid");
  if (list.length === 0 || list.length > STAFF_ASSERTION_MAX_REQUESTS || requests.length !== list.length) {
    return refuse(400, "requests_invalid");
  }
  if (scope === "read" && requests.some((r) => r.method !== "GET")) return refuse(400, "scope_mismatch");

  const code = str(body.totp).replace(/\s+/g, "");
  const admission = code ? await reserveStaffFactor(deps, req, who, now) : null;
  if (admission && "status" in admission) return admission;
  const proof = admission ? await readStaffTotp(deps, who.staffId, code, now) : null;
  const door = staffDb(deps);
  const outcome = await (door as unknown as Tx).transaction(async (tx) => {
    const user = await lockStaffUser(tx, who.staffId);
    const live = await lockStaffSession(tx, who, deps.now);
    if (!user || !live) return { status: 401, code: "staff_session_required" };
    const roles = await liveRolesOf(tx, who.staffId, true);
    const at = deps.now();
    if (live.expiresAt.getTime() <= at.getTime()) return { status: 401, code: "staff_session_required" };
    if (!rolesAdmit(roles, "any")) return { status: 403, code: "role_required" };

    let tier: StaffAssertionTier = 0;
    if (proof !== null) {
      if (typeof proof === "string" || !await advanceStaffTotp(tx, user, proof, at)) {
        return { status: 401, code: "totp_invalid" };
      }
      await stampStaffSession(tx, live.id, at);
      tier = 2;
    } else if (scope === "write") {
      if (at.getTime() - live.lastTwofaAt.getTime() > STAFF_STEP_UP_WINDOW_SECONDS * 1000) {
        return { status: 403, code: "step_up_required" };
      }
      tier = 1;
    }

    const iat = Math.floor(at.getTime() / 1000);
    const exp = iat + (scope === "write" ? STAFF_ASSERTION_WRITE_TTL_SECONDS : STAFF_ASSERTION_READ_TTL_SECONDS);
    const assertions = requests.map((r) => {
      const claims: StaffAssertionClaims = {
        v: 1, iss: STAFF_ASSERTION_ISSUER, aud: audience, sub: user.id, sid: live.id,
        label: user.email.slice(0, 200), roles, tier, rid: requestId,
        req: requestDigest(r.method, r.path, r.bodySha256), iat, exp, jti: newJti(),
      };
      return mintStaffAssertion(claims, key);
    });
    await recordStaffEvents(carryBinding(door, tx), rowsFor("ok", null, tier, { ...who, email: user.email, roles }, at));
    const answer: StaffAssertionAnswer = { assertions, expiresAt: new Date(exp * 1000).toISOString(), kid: key.kid, tier };
    return { answer };
  });
  if (outcome.answer) {
    for (const slot of admission?.reservations ?? []) await throttleClear(door, slot.key);
    return { status: 200, body: outcome.answer };
  }
  if (admission) {
    if (outcome.code === "totp_invalid" && proof === "invalid") await failedFactor(deps, who, admission.reservations, now);
    else await refundStaff(deps, admission.reservations, now);
  }
  if (outcome.code === "staff_session_required") return { status: 401, body: { error: { code: outcome.code } } };
  return refuse(outcome.status, outcome.code);
}

/* ── staff roles ──────────────────────────────────────────────────────────────────────── */

/**
 * `POST /admin/staff/roles` — an owner grants or revokes one role, with a TOTP consumed by this
 * call (tier 2). Nobody changes their own roles. Inside the transaction every live owner grant is
 * locked `FOR UPDATE` and the caller must still be among them: two owners revoking each other at
 * once serialize, the second finds it is no owner any more, and the last owner stays.
 */
async function changeRole(
  body: Record<string, unknown>, deps: ApiDeps, req: Request,
): Promise<{ status: number; body: unknown }> {
  const now = deps.now();
  const who = await resolveStaffSession(staffDb(deps), staffTokenOf(body), now);
  if (!who) return { status: 401, body: { error: { code: "staff_session_required" } } };
  const requestId = adoptRequestId(req, deps);
  const op = str(body.op);
  const role = str(body.role) as StaffRole;
  const action: StaffAuditAction = op === "revoke" ? "staff.role_revoke" : "staff.role_grant";
  const refuse = async (status: number, code: string, target?: string): Promise<{ status: number; body: unknown }> => {
    await recordStaffEvents(staffDb(deps), [{
      requestId, at: now, action, outcome: "refused", refusalCode: code, actor: actorOf(who),
      detail: target && (STAFF_ROLES as readonly string[]).includes(role) ? { role, targetStaffUserId: target } : {},
    }]);
    return { status, body: { error: { code } } };
  };

  if (!rolesAdmit(who.roles, ["owner"])) return refuse(403, "role_required");
  if (op !== "grant" && op !== "revoke") return refuse(400, "op_invalid");
  if (!(STAFF_ROLES as readonly string[]).includes(role)) return refuse(400, "role_invalid");
  const code = str(body.totp).replace(/\s+/g, "");
  if (!code) return refuse(401, "totp_required");
  const admission = await reserveStaffFactor(deps, req, who, now);
  if ("status" in admission) return admission;
  const proof = await readStaffTotp(deps, who.staffId, code, now);
  if (typeof proof === "string") {
    if (proof === "used") await refundStaff(deps, admission.reservations, now);
    else await failedFactor(deps, who, admission.reservations, now);
    return refuse(401, "totp_invalid");
  }

  const email = normalizeEmail(body.staffEmail);
  const [target] = email
    ? await staffDb(deps).select({ id: staffUsers.id }).from(staffUsers).where(eq(staffUsers.email, email)).limit(1)
    : [];
  if (!target || target.id === who.staffId) await refundStaff(deps, admission.reservations, now);
  if (!target) return refuse(404, "staff_not_found");
  if (target.id === who.staffId) return refuse(409, "self_change_refused", target.id);

  const door = staffDb(deps);
  const outcome = await (door as unknown as Tx).transaction(async (tx) => {
    const user = await lockStaffUser(tx, who.staffId);
    const session = await lockStaffSession(tx, who, deps.now);
    if (!user || !session) return { status: "signed_out" } as const;
    const owners = await tx.select({ id: staffRoleGrants.staffUserId }).from(staffRoleGrants)
      .where(and(eq(staffRoleGrants.role, "owner"), isNull(staffRoleGrants.revokedAt)))
      .orderBy(staffRoleGrants.staffUserId)
      .for("update");
    const roles = await liveRolesOf(tx, who.staffId, true);
    const live = await tx.select({ grantedAt: staffRoleGrants.grantedAt }).from(staffRoleGrants)
      .where(and(eq(staffRoleGrants.staffUserId, target.id), eq(staffRoleGrants.role, role), isNull(staffRoleGrants.revokedAt)))
      .for("update");
    const at = deps.now();
    if (session.expiresAt.getTime() <= at.getTime()) return { status: "signed_out" } as const;
    const record = (o: "ok" | "no_change" | "refused", refusalCode: string | null): Promise<void> =>
      recordStaffEvents(carryBinding(door, tx), [{
        requestId, at, action, outcome: o, refusalCode, actor: actorOf({ ...who, email: user.email, roles }),
        detail: { role, targetStaffUserId: target.id },
      }]);
    if (!owners.some((o) => o.id === who.staffId)) {
      await record("refused", "role_required");
      return { status: "role_required" } as const;
    }
    if (!await advanceStaffTotp(tx, user, proof, at)) return { status: "totp_invalid" } as const;
    await stampStaffSession(tx, session.id, at);
    if ((op === "grant") === (live.length > 0)) {
      await record("no_change", null);
      return { status: "ok", changed: false, at } as const;
    }
    if (op === "grant") {
      await tx.insert(staffRoleGrants).values({ staffUserId: target.id, role, grantedBy: who.staffId, grantedAt: at });
    } else {
      await tx.update(staffRoleGrants).set({ revokedAt: at, revokedBy: who.staffId })
        .where(and(eq(staffRoleGrants.staffUserId, target.id), eq(staffRoleGrants.role, role), isNull(staffRoleGrants.revokedAt)));
    }
    await record("ok", null);
    return { status: "ok", changed: true, at } as const;
  });
  if (outcome.status === "signed_out" || outcome.status === "role_required" || outcome.status === "totp_invalid") await refundStaff(deps, admission.reservations, now);
  if (outcome.status === "signed_out") return { status: 401, body: { error: { code: "staff_session_required" } } };
  if (outcome.status === "role_required") return { status: 403, body: { error: { code: "role_required" } } };
  if (outcome.status === "totp_invalid") {
    return refuse(401, "totp_invalid");
  }
  for (const { key } of admission.reservations) await throttleClear(door, key);
  return { status: 200, body: { ok: true, op, role, changed: outcome.changed, at: outcome.at.toISOString() } };
}

/**
 * Every one is `public + anonymous + raw`, exactly as the reads are, and for the same
 * reason: `ANONYMOUS_PIPELINE` resolves no customer session, so there is no `users` row whose
 * state could be confused with a staff one. Recovery uses a separate operator credential.
 *
 * NONE of them carries `staffStepUp`, and that is the point: this group IS the second factor.
 * `admin-step-up-census.test.ts` classifies every `/admin/*` route as identity, read or write and
 * requires the flag on exactly the writes, so neither list can drift in silence.
 */
const OPTIONS = { public: true, anonymous: true, raw: true } as const;
const COST = "unauthenticated" as const;

/* `relay: false` throughout: the hosted console's own surface, never forwarded by a Cloud-mode
 * install's relay. Declared per route because the field has no default. */
export const adminStaffRoutes: Route[] = [
  { method: "POST", pattern: "/admin/staff/session", relay: false, cost: COST, options: OPTIONS, handler: staffRoute("session", signIn) },
  { method: "POST", pattern: "/admin/staff/totp/begin", relay: false, cost: COST, options: OPTIONS, handler: staffRoute("totp/begin", totpBegin) },
  { method: "POST", pattern: "/admin/staff/totp/confirm", relay: false, cost: COST, options: OPTIONS, handler: staffRoute("totp/confirm", totpConfirm) },
  { method: "POST", pattern: "/admin/staff/step-up", relay: false, cost: COST, options: OPTIONS, handler: staffRoute("step-up", stepUp) },
  { method: "POST", pattern: "/admin/staff/totp/reset", relay: false, cost: COST, options: OPTIONS, handler: staffRoute("totp/reset", totpReset) },
  { method: "POST", pattern: "/admin/staff/whoami", relay: false, cost: COST, options: OPTIONS, handler: staffRoute("whoami", whoami) },
  { method: "POST", pattern: "/admin/staff/sign-out", relay: false, cost: COST, options: OPTIONS, handler: staffRoute("sign-out", signOut) },
  // Both verify their own factor: the mint by the session's step-up stamp or a TOTP in its body,
  // the roles change by a TOTP in its body alone. Neither carries `withStaffStepUp`.
  { method: "POST", pattern: "/admin/staff/assertion", relay: false, cost: COST, options: OPTIONS, handler: staffRoute("assertion", mintAssertions) },
  { method: "POST", pattern: "/admin/staff/roles", relay: false, cost: COST, options: OPTIONS, handler: staffRoute("roles", changeRole) },
];
