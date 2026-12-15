import { hashToken, type AuthConfig } from "@trafficflow/services/mail";
// TYPE-ONLY, and deliberately from the full barrel: `OAuthTokens` describes the hosted
// ceremony's response shape. A type import is erased, so this costs the local artifact
// nothing at runtime — it is not a module-graph edge in the emitted JS.
import type { OAuthTokens } from "@trafficflow/services";

/* This file is the minting half of the cookie seam; `csrf.ts` is the verifying half.
 * Everything here mints the browser session for a completed sign-in ceremony — the one thing
 * a single-user local install never does. The boundary is the composed gate, not the module
 * graph: every desktop door composes `allowCookieAuth: false`, which gates cookie ingress and
 * egress alike, and the zero-Set-Cookie census in `desktop-host.test.ts` sweeps the whole door.
 * What this file must never gain is a caller that mints outside that gate. Written without a
 * literal Set-Cookie string in prose: the web client's rewrite suite greps this file for every
 * backticked cookie assignment and asserts its attributes. A session from before the CSRF
 * derivation changed answers 403 `csrf_failed` once; the client refreshes and retries. */

/* The `Max-Age` of every cookie here follows `cfg`, and that is this file's only relationship
 * to session lifetimes. `cfg.refreshTtlMs` is the cookie surface's rolling window by
 * definition (`packages/services/src/auth/config-types.ts`); the browser's copy and the
 * `refresh_tokens` row are re-issued from the same number on every successful
 * `POST /auth/refresh`. The native surface's longer window never reaches this file — a bearer
 * client gets a JSON token pair and no Set-Cookie. Every cookie minted here is host-only (no
 * `Domain=`) and must stay so; the rewrite suite asserts that beside `HttpOnly`, `SameSite`,
 * `Secure` and the refresh path. Readers require each root name's `__Host-` spelling ({@link
 * jarCookie}). The path-scoped refresh cookie keeps its narrow path. */
const seconds = (ms: number): number => Math.floor(ms / 1000);

/** Root credentials are read only in their host-bound spelling. */
export const HOST_PREFIX = "__Host-";
export const SESSION_COOKIE = "tf_session";
export type CredentialCookie = typeof SESSION_COOKIE | "tf_csrf" | "tf_resume" | "tf_owner" | "tf_family";

export function jarCookie(jar: Readonly<Record<string, string>>, name: CredentialCookie): string | undefined {
  return jar[HOST_PREFIX + name];
}

/**
 * The name of the RESUME MARKER — see {@link sessionCookies}. Exported because
 * `apps/webapp/app/session-gate.ts` reads it and the two must not drift.
 */
export const RESUME_COOKIE = "tf_resume";

/**
 * The resume marker's value: the digest of the refresh token minted beside it, which is that
 * token's `refresh_tokens.token_hash`. It names the browser's family and grants nothing: no door
 * accepts a digest as a credential, and only a completed full sign-in on this jar reads it back
 * (`webSession`), to retire that family when it is the signer's own.
 */
const resumeMarkerFor = hashToken;

const RESUME_MARKER = /^(?:cal\.)?[A-Za-z0-9_-]{43}$/;

/**
 * The marker a jar presented, or `null`: a legacy `1` or anything not a digest names no family. A
 * desktop's sign-in body carries the same digest as `previousSession` (`ServiceContext.supersedesInstall`).
 */
export function presentedResumeMarker(raw: unknown): string | null {
  return typeof raw === "string" && RESUME_MARKER.test(raw) ? raw : null;
}

/**
 * The name of the OWNER MARKER — see {@link sessionCookies}. Exported because
 * `apps/webapp/app/shell/owner-cookie.ts` reads it and the two must not drift.
 */
export const OWNER_COOKIE = "tf_owner";
export const FAMILY_COOKIE = "tf_family";

export function jarAwaitsBrowserLogout(jar: Readonly<Record<string, string>>): boolean {
  return jarCookie(jar, OWNER_COOKIE) === "signed_out_pending";
}

const FAMILY_CLEAR = `__Host-${FAMILY_COOKIE}=; SameSite=Strict; Secure; Path=/; Max-Age=0`;

/**
 * The account-id characters this will put in a cookie value, and nothing else. It keeps an id
 * whose shape the browser cannot store — a separator, a space, a newline — out of a header we
 * assemble by concatenation, the only way a value could become an attribute. Applied to the id we
 * mint from (a future id format that broke this is a cookie not set, not a header that lies) and
 * to the account header (`app.ts`). `null` means "no marker" and is always safe: the client
 * falls back to asking `GET /auth/session` first. Account ids are UUIDs, inside the set.
 */
const OWNER_SAFE = /^[A-Za-z0-9._~-]{1,128}$/;

export function ownerCookieValue(raw: string | null | undefined): string | null {
  return typeof raw === "string" && OWNER_SAFE.test(raw) ? raw : null;
}

/**
 * The web session cookies: `tf_session` (access, HttpOnly), `tf_refresh` (HttpOnly, scoped to
 * `/auth/refresh` and read by that one route alone, a census holds it), `tf_csrf` (readable, the
 * SPA's double-submit header), all `SameSite=Strict; Secure`; `tf_resume`, deliberately `Lax` and
 * not a credential (the refresh token's digest, {@link resumeMarkerFor}), living as long as the
 * refresh token so the edge can send a lapsed session to the resume splash; and `tf_owner`, the
 * account id (an identifier, never a credential) so the client opens the account-named mirror at
 * once: not HttpOnly, host-only, `Secure`, `Strict`, never set for an enrollment session. `owner`
 * is the account a sign-in resolved; a renewal passes `null` and leaves the jar's marker alone.
 */
export function sessionCookies(
  tokens: OAuthTokens,
  csrfToken: string,
  cfg: AuthConfig,
  owner: string | null,
  familyId?: string,
): string[] {
  const accessMax = seconds(cfg.accessTtlMs);
  const refreshMax = seconds(cfg.refreshTtlMs);
  return [
    HOST_PREFIX + `tf_session=${tokens.accessToken}; HttpOnly; SameSite=Strict; Secure; Path=/; Max-Age=${accessMax}`,
    `tf_refresh=${tokens.refreshToken}; HttpOnly; SameSite=Strict; Secure; Path=/auth/refresh; Max-Age=${refreshMax}`,
    HOST_PREFIX + `tf_csrf=${csrfToken}; SameSite=Strict; Secure; Path=/; Max-Age=${accessMax}`,
    // The edge reads it by presence only; the value names the family ({@link resumeMarkerFor}).
    // HttpOnly — nothing in the client needs to see it, and a marker JS cannot touch is a marker
    // XSS cannot plant.
    `__Host-${RESUME_COOKIE}=${resumeMarkerFor(tokens.refreshToken)}; HttpOnly; SameSite=Lax; Secure; Path=/; Max-Age=${refreshMax}`,
    ...ownerCookie(owner, cfg),
    // A stable, readable identifier for matching tabs across access-token rotation.
    ...(familyId && ownerCookieValue(familyId)
      ? [`__Host-${FAMILY_COOKIE}=${familyId}; SameSite=Strict; Secure; Path=/; Max-Age=${refreshMax}`] : []),
  ];
}

/**
 * The account marker's own Set-Cookie line, or nothing at all.
 *
 * Minted only beside a session a sign-in created ({@link sessionCookies}). The session read and the
 * renewal used to write it too, decided from the jar as their request left, so an answer landing after
 * a Sign out press named the account over the client's pending word; the web client now puts a lost
 * marker back itself. One spelling of these attributes, so no write acquires a different `Path` or a
 * `Domain=`. `null` and a value outside {@link ownerCookieValue}'s set both mint nothing, which is
 * always safe: the client falls back to asking.
 */
export function ownerCookie(owner: string | null, cfg: AuthConfig): string[] {
  const ownerId = ownerCookieValue(owner);
  if (!ownerId) return [];
  return [`__Host-${OWNER_COOKIE}=${ownerId}; SameSite=Strict; Secure; Path=/; Max-Age=${seconds(cfg.refreshTtlMs)}`];
}

/** The refresh cookie's clear, at the path it is set on: one spelling for both answers that expire it. */
const REFRESH_CLEAR = "tf_refresh=; HttpOnly; SameSite=Strict; Secure; Path=/auth/refresh; Max-Age=0";

/**
 * The web cookies for an ENROLLMENT-scoped session. Two set, not three, and
 * short-lived: `tf_session` carries the enrollment token so the browser's enrollment
 * POSTs authenticate exactly like any other cookie request, `tf_csrf` keeps the
 * double-submit guard in force (CSRF semantics are unchanged), and there is
 * deliberately NO `tf_refresh` — no refresh token exists for an enrollment session,
 * so nothing can extend it past `loginTokenTtlMs`. Attributes are byte-for-byte the
 * ones {@link sessionCookies} uses; only the lifetime differs.
 *
 * AND THE JAR'S EARLIER FAMILY GOES: its `tf_refresh` and `tf_resume`, expired as the sign-out
 * door expires them. Left beside the enrollment session, they sent the browser to the resume
 * splash once it lapsed, and the splash renewed that family — another account's mailbox on a
 * shared computer, after a sign-out the server never confirmed. A full sign-in replaces both.
 */
export function enrollmentCookies(
  enrollmentToken: string, csrfToken: string, cfg: AuthConfig, familyId?: string,
): string[] {
  const max = seconds(cfg.loginTokenTtlMs);
  return [
    HOST_PREFIX + `tf_session=${enrollmentToken}; HttpOnly; SameSite=Strict; Secure; Path=/; Max-Age=${max}`,
    HOST_PREFIX + `tf_csrf=${csrfToken}; SameSite=Strict; Secure; Path=/; Max-Age=${max}`,
    REFRESH_CLEAR,
    ...clearResumeCookie(),
    ...(familyId && ownerCookieValue(familyId)
      ? [`__Host-${FAMILY_COOKIE}=${familyId}; SameSite=Strict; Secure; Path=/; Max-Age=${max}`] : [FAMILY_CLEAR]),
  ];
}

/**
 * The session cookies and markers with `Max-Age=0` (expire on logout / session death). The resume marker must
 * be cleared: a logout that left it behind sends the next visit to the resume splash, which
 * fails and bounces to the landing. The attributes must match the set exactly,
 * `SameSite=Lax` included, or the browser treats it as a different cookie and the deletion
 * silently does nothing. The `tf_owner` marker must be cleared for a sharper reason: it tells the
 * next visit to open a mirror before asking who is there, and on a shared machine that paints
 * a signed-out person's chrome from a database the sign-out was supposed to end. The web
 * client also clears it and wipes the mirror (`apps/webapp/app/sign-out.ts`).
 */
export function clearSessionCookies(): string[] {
  return [
    ...clearBoth("__Host-tf_session=; HttpOnly; SameSite=Strict; Secure; Path=/; Max-Age=0"),
    REFRESH_CLEAR,
    ...clearBoth("__Host-tf_csrf=; SameSite=Strict; Secure; Path=/; Max-Age=0"),
    ...clearResumeCookie(),
    ...clearBoth(`__Host-${OWNER_COOKIE}=; SameSite=Strict; Secure; Path=/; Max-Age=0`),
    ...clearBoth(FAMILY_CLEAR),
  ];
}

/** Expire pre-upgrade cookies at the same time as their replacements. */
function clearBoth(line: string): string[] {
  return line.startsWith(HOST_PREFIX) ? [line, line.slice(HOST_PREFIX.length)] : [line];
}

const RESUME_CLEAR = `__Host-${RESUME_COOKIE}=; HttpOnly; SameSite=Lax; Secure; Path=/; Max-Age=0`;

/** The resume marker's clear alone, with the attributes it was set with (`Lax` included). */
export function clearResumeCookie(): string[] {
  return clearBoth(RESUME_CLEAR);
}
