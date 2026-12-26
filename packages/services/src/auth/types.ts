import type { KeyProvider, PasswordHasher } from "./crypto.js";

// ── Contract §2.1 shared auth DTOs ──

export interface TwofaEnrolled {
  webauthn: boolean;
  totp: boolean;
  recoveryCodes: boolean;
  recoveryCount?: number;
  recoveryGeneration?: string;
}

/** One passkey as its person sees it. */
export interface PasskeyDTO {
  id: string;
  label: string;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface SessionUser {
  userId: string;
  accountId: string;
  email: string;
  displayName: string;
  twofaEnrolled: TwofaEnrolled;
  /**
   * Has this address been proven (`users.email_verified_at` is set)?
   *
   * Published so `JoinScreen`'s `bootstrap()` can derive the `verify` step from SERVER state
   * like every other step, rather than from client memory of whether a mail was sent. A boolean
   * and not the timestamp: the client's only question is whether the gate will let it through,
   * and the exact instant is nobody's business but ours.
   */
  emailVerified: boolean;
}

export interface LoginChallenge {
  status: "twofa_required";
  accountId: string;
  loginToken: string;
  methods: Array<"webauthn" | "totp" | "recovery_code">;
}

/**
 * The first-session DTO of onboarding. `register` — and a re-entry `login` by a user with ZERO
 * 2FA methods — returns this: an ENROLLMENT-SCOPED session reaching only the `enrollmentOk`
 * routes, no `lastTwofaAt`, NO refresh token, expiring in `loginTokenTtlMs`. Unlike {@link
 * SessionEstablished}, the token is NOT stripped from the web route's body: pre-session there is
 * no cookie and no bearer header, so the wire carries no signal of client type. It is returned in
 * the body AND mirrored into `tf_session`/`tf_csrf`, named `enrollmentToken`, never `accessToken`
 * — its blast radius is the caller's own 2FA enrollment, for ~5 minutes, revoked the instant a
 * first factor lands.
 */
export interface EnrollmentSessionEstablished {
  status: "enrollment";
  user: SessionUser;
  /** The one thing this session may do. */
  next: "enroll_2fa";
  /** The enrollment-scoped bearer token (native), also set as `tf_session` (web). */
  enrollmentToken: string;
  /** Seconds until the enrollment session dies; no refresh can extend it. */
  expiresIn: number;
}

/**
 * The PUBLIC register path's outcome — deliberately no session and no information about the
 * address. `POST /auth/register` answers this, and only this, whenever the open gate was used:
 * identically whether the address was fresh (account created, verification mail sent) or already
 * registered (nothing created, `account_exists` mail sent). `mailed` exists for the operator
 * smoke path and the suite, read INSIDE the trust boundary; the route must never put it on the
 * wire — the same rule, and past mistake, as `WaitlistService.join`'s `mailed`. There is
 * intentionally no field distinguishing the branches, not even a private one the route could
 * accidentally serialise.
 */
export interface RegistrationPending {
  status: "verification_pending";
  /** Did a mail physically go out? INTERNAL — never serialise this. */
  mailed: boolean;
}

/**
 * `POST /auth/register`. Two shapes, discriminated on `status`:
 *  - `enrollment` — the INVITE path: 201 + an enrollment-scoped session.
 *    Reachable only by a caller who proved they hold an invite bound to this address (or an
 *    operator bootstrap code), which is what keeps its 409 `email_taken` a fact about the
 *    caller themselves rather than an oracle.
 *  - `verification_pending` — the PUBLIC path. Constant 202, no session, no cookies.
 */
export type RegistrationResult = EnrollmentSessionEstablished | RegistrationPending;

/**
 * `POST /auth/verify-email`. Two shapes, discriminated on `status`:
 *  - `enrollment` — the address is now proven AND the user has no enrolled factor, so the
 *    same enrollment session `login`'s re-entry path would have minted is returned and the
 *    wizard continues straight into the passkey step.
 *  - `verified` — the address is now proven and the user already has a factor. No session is
 *    minted: a mailed link must not be able to hand out a credential for an account that is
 *    already protected by a second factor. The caller signs in normally.
 *  - `already_verified` — the password was correct and the address was previously confirmed.
 *    The caller signs in normally here, too.
 */
export interface EmailVerified {
  status: "verified" | "already_verified";
}

export type VerifyEmailResult = EnrollmentSessionEstablished | EmailVerified;

/**
 * `POST /auth/login` (200). Two outcomes, discriminated on `status`:
 *  - `twofa_required` — the normal path: a login token + the enrolled methods.
 *  - `enrollment` — the RE-ENTRY path: the password was correct but the user has no
 *    enrolled method, so there is no second factor to challenge. Returning
 *    `{twofa_required, methods: []}` (pre-S2 behaviour) was an unrecoverable dead
 *    end — no endpoint accepts a login token with zero methods.
 */
export type LoginResult = LoginChallenge | EnrollmentSessionEstablished;

export interface OAuthTokens {
  accessToken: string;
  refreshToken: string;
  tokenType: "Bearer";
  expiresIn: number;
}

export interface SessionEstablished {
  status: "authenticated";
  user: SessionUser;
  tokens?: OAuthTokens;   // native (bearer); web moves these to cookies + strips (1f)
}

export interface RecoveryCodesResp {
  codes: string[];
  generation: string;
  generatedAt: string;
}

/**
 * `devices.kind`'s CLOSED vocabulary — what a device row says it is, so the staleness alarm and
 * the device views can name WHICH install went dark. `"macos"` is the LEGACY spelling and stays
 * admissible for ever: every pre-vocabulary row carries it, the shipped desktop still declares
 * it, and a closed set refusing its own history would 400 the installed base — it reads as "a
 * native desktop of unrecorded platform". `"web"` keeps its structural meaning (the one kind the
 * staleness alarm excludes). Clients declare the platform-qualified kinds on three seams — the
 * desktop-link claim, the TOTP verify, the pairing redeem — whitelist-gated per seam and never
 * able to choose a lifetime surface. Absent stays what it always was.
 */
export type DeviceKind =
  | "web"
  | "macos"
  | "desktop-linux" | "desktop-macos" | "desktop-windows"
  | "mobile-android" | "mobile-ios";

export interface Device {
  id: string;
  kind: DeviceKind;
  label: string;
  createdAt: string;
  lastSeenAt: string;
  ip: string;
  current: boolean;
  /**
   * Does a `devices` row back this session? `true` = a NAMED device (a pairing redeem's
   * mint, the desktop's macos claim) — listed individually and revoked by its device id.
   * `false` = a plain browser sign-in (`device_id IS NULL`) — a client may collapse these
   * into one group, and `POST /devices/revoke-web-sessions` sweeps exactly this set.
   */
  named: boolean;
  pushToken?: { transport: "apns" | "webpush"; registeredAt: string } | null;
}

/**
 * A refresh-reuse sweep of the caller's own account, told to a full session minted after it (`GET
 * /auth/session`): the sweep row's id, which the acknowledgement names, when it happened, and what
 * kind of client the swept session was (`null` when that is no longer known). No family, session,
 * depth or address: the person needs the fact, and the evidence stays in `auth_events`.
 */
export interface ReuseSweep {
  id: string;
  at: string;
  client: DeviceKind | null;
}

export interface AuthAuditEvent {
  at: string;
  event:
    | "login" | "login_failed" | "2fa_verified" | "2fa_failed"
    | "logout" | "device_revoked" | "recovery_used" | "lockout"
    // One phone app minted a single-use code that hands its sign-in to its sibling app on the same phone (the
    // detail names the minting device and the target app's word, never the code or the challenge).
    | "app_handoff_issued"
    // An ENROLLMENT-scoped session was issued on the password factor alone
    // (register, or a re-entry login with zero enrolled methods). Recorded so the
    // audit trail shows every password-only session issuance, not just full logins.
    | "enrollment_started"
    // This user's address was PROVEN — a mailed single-use token was presented together
    // with the account password. Audited because it is a privilege change (it is what opens
    // Checkout and `POST /mailboxes` via `withVerifiedEmail`), and because the pre-hijack
    // `verifyEmail` is built to prevent would, if it were ever reachable again, be visible
    // here as a verification whose `ip` does not match the registration's.
    | "email_verified"
    // A one-use desktop handoff code was minted from a step-up-cleared browser session
    // (`POST /auth/desktop-link`). Recorded because holding that code IS holding the session
    // for the next two minutes: the `login` row the claim writes carries the DESKTOP's ip and
    // would otherwise be the first and only sign that a second machine now has a rolling 400-day
    // credential. Seeing the pair — an issue here, a login from elsewhere moments later — is
    // what tells the account's owner whether that machine was theirs.
    | "desktop_link_issued"
    // A desktop's approval request was CONFIRMED in a step-up-cleared browser (`POST
    // /auth/desktop-approval/:id/confirm`), DENIED there ("Not me"), or REFUSED — killed by its
    // fifth wrong verifier. The confirm is the moment a second machine was let in, so it is on
    // the account's own trail beside the `login` row the desktop's claim writes moments later.
    | "desktop_approval_confirmed" | "desktop_approval_denied" | "desktop_approval_refused"
    // Refresh-token REUSE DETECTION revoked a whole session family: a consumed token was
    // presented again outside the concurrency grace (`rotateRefresh`'s reuse branch). Recorded
    // because the sweep is otherwise SILENT on every surface — the client just starts getting
    // 401s and the server keeps no record of why (the Aug-21 incident was reconstructed from
    // raw session rows). Either a stolen token was replayed or a client's rotation is broken;
    // both are worth a row. The `device` field carries `family=<id> session=<id>` — the
    // machine-readable half an investigation starts from — instead of a user agent, which the
    // reuse presentation does not reliably have. Then `depth=<n> tail_age_s=<s>`, evidence only.
    | "refresh_reuse_revoked"
    // The person pressed OK on a sweep a full session minted after it was told of (`POST
    // /auth/reuse-sweeps/ack`); `device` carries `ack=<the sweep row's id>` and nothing else, and
    // `GET /auth/session` lists no sweep that has one.
    | "refresh_reuse_acknowledged"
    // The LOST-RESPONSE RECOVERY in `rotateRefresh` re-admitted a stale cookie presentation:
    // a consumed token was re-presented outside the concurrency grace, but its family's tail
    // had NEVER been used — the shape a browser leaves when a rotation committed server-side
    // and the response never landed (lid closed mid-refresh; measured twice on one account,
    // 2026-08-27/28). The dormant tail is consumed in the same act and a fresh rotation
    // issued, so exactly one live tip exists afterwards. Recorded because recovery is the one
    // place a stale token buys a working credential, and an investigation must be able to see
    // every such re-admission next to the reuse sweeps. The `device` field carries
    // `family=<id> session=<id>`, the reuse row's exact convention.
    | "refresh_recovered"
    // A RETRY OF AN UNANSWERED ATTEMPT was answered instead of swept: a consumed token came back
    // naming the very attempt that spent it, inside that token's own window, so the client's
    // rotation response had been lost and it was finishing its own rotation. The live tail is
    // consumed in the same act and its replacement minted. Recorded beside the two rows above
    // because this is the third place a spent token buys a credential — and the one whose
    // residual is a captured wire, so every admission has to be visible. `device` carries
    // `family=<id> session=<id>`, never the attempt id, which is the client's own string.
    | "refresh_replayed"
    // A presentation REFUSED AS EXPIRED: the rolling window closed (`cause=lapsed`), or a newer line
    // had killed the row (`cause=superseded`), the late answer a jar kept. Counted so a sign-out
    // nobody revoked is visible; `device` carries `family=<id> session=<id> cause=<cause>`.
    | "refresh_expired"
    // The maintenance reaper revoked a device-less session unseen past its idle limit; `device`
    // carries `family=<id> session=<id> idle_d=<days>`, and the row has no ip.
    | "session_reaped"
    // A family SWEPT because a row the replay arm killed, under one attempt's name, came back
    // under another: a captured renewal request was replayed, or a late answer landed over the
    // replay's line. Its own name so the reuse alert, which reads event names only, can tell it
    // from a stolen token; `device` carries the reuse row's keys, then `cause=attempt_mismatch`.
    | "refresh_attempt_revoked"
    // The password was changed from a stepped-up session (`POST /auth/password`), and every other
    // session family went with the old one; `password_change_refused` is a wrong current password
    // there, counted on the sign-in lockout. Neither row carries a password.
    | "password_changed" | "password_change_refused" | "password_reset";
  method?: "webauthn" | "totp" | "recovery_code" | "password";
  ip: string;
  device?: string;
}

// ── Configuration & dependency injection ──

/* THE CONFIGURATION SHAPE lives in `config-types.ts`, and this file keeps the ceremony. The
 * split is about who may NAME what: origin validation and the defaults builder run in every
 * deployment, including one that performs no registration, no passkey enrolment and no second
 * factor, and they must be able to describe a configuration without naming the DTOs of a
 * ceremony they never run. Re-exported, so no existing import moves. */
export type { AuthConfig } from "./config-types.js";
import type { AuthConfig } from "./config-types.js";

export interface AuthDeps {
  config: AuthConfig;
  keyProvider: KeyProvider;
  passwordHasher: PasswordHasher;
  /**
   * The customer mailer, or absent/null on a deployment with none. OPTIONAL, and absence is a
   * first-class state rather than a misconfiguration — the same shape `WaitlistService` uses, for
   * the same reason: recording a signup must not depend on the mail provider being reachable.
   * Typed as the POLICY object (`MailService`), never a bare `MailerPort`: a service holding the
   * port holds an unthrottled mail-bomb primitive (see `mail/port.ts`). One consequence is
   * enforced rather than documented: with `publicSignup` on and this absent, `register` refuses
   * `503 signup_unavailable` instead of creating accounts whose only continuation is a mail that
   * cannot be sent.
   */
  mail?: import("../mail/mail-service.js").MailService | null;
  /** Owe the person a mail about a sign-in from a device or network not seen lately. Off unless the host says so. */
  newDeviceMail?: boolean;
  /** Keep reset mail delivery alive after the host answers the request. */
  afterAnswer?: (work: Promise<unknown>) => void;
}
