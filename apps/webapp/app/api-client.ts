/**
 * The webapp's HTTP client for everything that is NOT delta-sync (that is `@ohmail/client-engine`'s HttpAdapter): auth + 2FA
 * enrollment, mailboxes, billing. Three facts keep it small. Same-origin: the API sits behind this app's own `/api` rewrite —
 * no CORS, no preflight, default `same-origin` credentials; an absolute `NEXT_PUBLIC_API_BASE` is a build failure in
 * `next.config.mjs`. The session lives in HttpOnly cookies this client cannot read; the one readable cookie is `tf_csrf`,
 * echoed in `X-CSRF-Token` on every cookie-authenticated mutation — "am I signed in?" is answered by `GET /auth/session`,
 * never a variable. And `Content-Type: application/json` on every body (`withRequestGuard` 415s anything else). Errors are
 * values: {@link ApiError} carries the server's own sentence, code and details verbatim — the UI displays, never re-derives
 * (`test/onboarding.test.ts` forbids the sentences in source).
 */

import type { SeedConfirmOptions } from "@ohmail/app-logic/mailboxes/first-run/use-seed-review";
import type { ScreenerAcknowledgement } from "@trafficflow/core/screener-acknowledgements";
import { aiCreditsOf, type AiCredits } from "@ohmail/app/settings/ai/budget";
import { csrfToken as readCsrfToken } from "./csrf";
import { readSessionFamily, EXPECTED_ACCOUNT_HEADER, EXPECTED_FAMILY_HEADER } from "./signed-out-signal";
import {
  REFRESH_ENDPOINT, isRecoverable, jarMark, mayRefreshFor, otherTabRenewalSettled, refreshInFlight, refreshSettled,
  resumeSession, retryAfterMsOf, sessionMints, withSessionCookieLock,
} from "./session-refresh";
import { sessionEndedResponse, SyncAbortedError } from "@ohmail/client-engine";
import { registerSessionTransport, sessionMayAsk } from "@ohmail/app-logic/session/session-truth";
import type { TravelledChangeWire } from "./shell/travelled-change";
import { afterFirstPaint, bootstrapLead, bootstrapStatus, bootstrapUrl, dropBootstrap, forgetBootstrap, firstRead, noteBootstrap, starting } from "./bootstrap-answer";
import { readOwner, readOwnerMarker, rememberOwner } from "@ohmail/app-logic/storage/owner-cookie";
import { refusedFactsOf, verdictOf } from "./access-verdict";
import { RETURN_DEBOUNCE_MS, readStoredVerdict, storeVerdict } from "@ohmail/app-logic/doors/wall-lift";
import { durableSessionRemove, durableSessionSet } from "@ohmail/app-logic/storage/durable";
import { planHintOf, type PlanHint } from "./plan-hint";
import { storageFactsOf, type StorageFacts } from "./shell/storage-state";
import { reuseSweepLinesOf } from "./shell/reuse-sweeps";
import { forgetOpenVerdict, markOpenVerdict, refusalIsStale } from "@ohmail/app-logic/session/access-window";
import {
  ACCOUNT_ERASED, ERASED_DECLARATION, accountErasedOwner, clearAccountErased, erasedCapture, hearAccountErased,
} from "@ohmail/app-logic/session/account-erased";
import { activeTranslator } from "./shell/locale";
import type { ProbeSending } from "@ohmail/app-logic/doors/onboarding";
import { SERVER_REFUSAL_CODES, refusalCopy } from "./shell/server-refusal";
import { webLane, type LaneTicket } from "@ohmail/app-logic/session/resume-lane";
import { clientDeclaration } from "./shell/client-declaration";
import { RELOAD_REMEDY, noticeServerAnswered, noticeUpdateAnswer, updateAnswerSentence } from "./shell/update-answer";
import { updateAnswerOf } from "@ohmail/client-engine";
import type { FirstReadProjection, MailboxListOptions } from "@ohmail/wire";
import { mailboxListPath } from "@ohmail/app-logic/mailboxes/pane/calls";
import type { AnswerOf, DraftStreamFrame, AwayResponderEdit, AwayResponderSaveReading, OnlyNamesOf, RequestOf } from "@ohmail/wire";
import type {
  ProfileImportAppliedWire, ProfileImportCandidateWire, ProfileImportPendingWire, ProfileImportStatusWire,
} from "@ohmail/app/profile-import";

export type {
  ProfileImportAppliedWire, ProfileImportCandidateWire, ProfileImportCountsWire, ProfileImportPendingWire, ProfileImportStatusWire,
} from "@ohmail/app/profile-import";

/**
 * A SENTENCE THIS CLIENT WRITES ITSELF, in the reader's language: the `session` catalogue's
 * words through the register the host sets, else the English literal (a bare test, a catalogue
 * not set yet). Only this file's own words go through here; a server's sentence is shown as the
 * server wrote it. Each literal is its catalogue key's English.
 */
function said(key: string, english: string): string {
  return activeTranslator("session")?.(key) || english;
}

/** What an answer without words of its own still says by its status: too many requests, nobody answering, a fault. */
function saidByStatus(status: number): string {
  if (status === 429) return said("tooMany", "Too many tries. Wait a moment and try again.");
  if (status >= 502 && status <= 504) return said("serverSilent", "The server did not answer. Try again in a moment.");
  if (status >= 500) return said("serverFault", "The server had a fault. Try again in a moment.");
  return said("somethingWrong", "That did not go through. Try again.");
}

/** The `/api` prefix the same-origin rewrite serves, or `null` on a build with no API armed. */
export const API_BASE: string | null = process.env.NEXT_PUBLIC_API_BASE ?? null;
const CLEAR_LOGOUT_HEADER = "X-Ohmail-Clear-Logout";

/**
 * THE SIGN-OUT DOOR, ASKED AT ITS BARE PATH — the refresh's own rule (`session-refresh.ts`).
 * `tf_refresh` is `Path=/auth/refresh`, so only a request below that path carries the credential
 * the door revokes by; under the `/api` prefix the same route answers without it, and its coded
 * 401 would read as a completed sign-out over a family nobody revoked. Module-local on purpose:
 * the desktop's stand-in mirrors every export of this file.
 */
const SIGN_OUT_PATH = `${REFRESH_ENDPOINT}/logout` as const;

/**
 * THE SIGN-OUT ENDS. Its door waits this long behind a renewal holding the refresh lock and then
 * goes without it (`withSessionCookieLock`'s sign-out terms), and the whole call, wait and request,
 * is given up at the deadline: the local half then runs and the server half is named unconfirmed.
 * It used to wait 15 s and refuse unasked, and once granted it waited on the request for ever.
 * Module-local for `SIGN_OUT_PATH`'s reason.
 */
const SIGN_OUT_LOCK_WAIT_MS = 3_000;
const SIGN_OUT_DEADLINE_MS = 10_000;

/** The `pagehide` hand of a Sign out press whose door request has not left yet (`auth.armLogoutOnLeave`). */
let logoutOnLeave: (() => void) | null = null;

function disarmLogoutOnLeave(): void {
  if (logoutOnLeave !== null) globalThis.window?.removeEventListener("pagehide", logoutOnLeave);
  logoutOnLeave = null;
}

/** Is this build wired to a server at all? `false` ⇒ demo/gate only. */
export const apiConfigured = (): boolean => typeof API_BASE === "string" && API_BASE.length > 0;

/**
 * A refusal from the API, with the SERVER's own message.
 *
 * `code` is the stable machine name (`invite_used`, `mailbox_limit_reached`,
 * `payment_required`, `step_up_required`, …). `message` is the sentence the service
 * wrote for a human. `details` is whatever the service attached — for the mailbox gate that
 * is `{mailboxLimit, mailboxCount, accessReason}`, which is what lets the UI say
 * "2 of 2 connected on Solo".
 */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
    /**
     * What the RESPONSE was, as distinct from what it said — see {@link ApiWire}. Defaulted so
     * every existing construction (and every test's) keeps its exact meaning: a hand-built
     * `ApiError` did not come off a wire, and `coded: false` is the truthful thing to say
     * about one.
     */
    readonly wire: ApiWire = { coded: false },
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/**
 * Facts about the response itself, which `status` and `code` cannot carry. `attempt()` fills `code:
 * "internal"` when there is no envelope, so a platform 502 with an HTML body and our own 500 arrived
 * identically — one means a route faulted, the other means nothing of ours ran. `coded` is the fact
 * that was being thrown away: did this refusal come from OUR envelope? `retryable` and
 * `retryAfterMs` come along because they were on the wire and dropped (`db_busy` sends both).
 * `retryable` is carried, NOT a verdict predicate: `rejectionOf` defaults it from the status, so
 * `retryable === false` is true of almost every clean refusal — it is here for backoff and reporting
 * (`sync-scheduler.ts` records the cost).
 */
export interface ApiWire {
  /** Did this come from our `{error:{code}}` envelope, rather than from a platform? */
  coded: boolean;
  /** The server's own `error.retryable`, when it stated one. Never a verdict — see above. */
  retryable?: boolean;
  /** `Retry-After`, in milliseconds, when the header named integer seconds. */
  retryAfterMs?: number;
}

/** A network failure or abort that left the client without a usable HTTP response. */
export const OFFLINE_CODE = "network_unreachable";

const SUGGESTION_PATH = "/screener/suggest";

interface RequestOptions {
  // `PUT` joined the union for `/away-responder`, the one endpoint in the contract whose write is a
  // FULL REPLACE rather than a partial update. The verb is part of that meaning, so it is spelled
  // rather than folded into `PATCH`: the route reads an omitted field as "reset it", and a client
  // that called it with PATCH would be describing the opposite of what happens.
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  body?: unknown;
  /** Extra headers (`Idempotency-Key`). `Content-Type` and CSRF are handled here. */
  headers?: Record<string, string>;
  signal?: AbortSignal;
  /** The live grant that authorized this quote or suggestion. Checked after transport waits. */
  maySendSuggestion?: () => boolean;
  onDraftPreview?: (text: string) => void;
  /** The confirmed account whose pane supplied this request. */
  expectedOwner?: string | null;
  expectedFamily?: string;
  /**
   * The front door asked for this, and nobody else may (see
   * {@link apiOwnerHolds}): a request marked `ceremony` is exempt from the
   * account boundary because it is how an identity is ESTABLISHED — it
   * necessarily runs before anybody could be bound. On the request, not the
   * path: `/auth/session` is two requests wearing one path — the front
   * door's confirmation, and six ordinary shell reads that want the
   * signed-in person's details. A path-wide exemption handed all six the
   * other account's answer. A flag is something a caller asks for by name and a reviewer can grep for.
   */
  ceremony?: boolean;
  /** The caller has already checked this session and will handle a refusal without renewing it. */
  noRefresh?: true;
  /**
   * Asked inside the session-cookie lock, the moment before a cookie-writing request leaves; `false`
   * refuses it unsent (`owner_mismatch`). The sign-out door's, from the pending sign-out's finisher: a jar
   * another tab signed in to while the door waited is not that sign-out's to present.
   */
  mayProceed?: () => boolean;
  /** A read the person is waiting for (a search, an export): the resume lane's cap does not hold it. */
  asked?: boolean;
  /**
   * The account the jar named when this tab pressed Sign out, on that press's own wake row DELETE and
   * nowhere else. The press marks the jar pending before it revokes, so the boundary would refuse the
   * DELETE the session still has to authorize; {@link apiOwnerVerdict} lets it through on that account.
   */
  signingOutOf?: string;
}

/**
 * The token reader, kept on this module's public surface — one line of forwarding, not a re-export,
 * and the difference is load-bearing for the desktop build. The implementation is in `app/csrf.ts`
 * (`session-refresh.ts` needs the same reader; defining it here closes a cycle).
 * `apps/desktop/src/no-api-client.ts` mirrors this module's exported surface as refusals; a bare
 * `export { csrfToken }` emits an `import { csrfToken } from "./csrf"` in the `.d.ts`, which the
 * stand-in reproduced relative to `apps/desktop/src` — where no such module exists; the stub
 * stopped compiling and the pre-push gate caught it. A `function` declaration's `.d.ts` form names
 * no other module, so the forwarding is explicit.
 */
export function csrfToken(): string | null {
  return readCsrfToken();
}


/**
 * Whose account is this client speaking for — the one boundary every Cloud
 * call crosses. The mirror's owner gate wraps the engine's ADAPTER, and most
 * of the signed-in surface never goes near one: a browser signed into A
 * holding a shell for B could regenerate B's recovery codes and TOTP secret,
 * mint pairing tokens, read billing. A per-pane check closes today's panes,
 * not tomorrow's; this is the seam every one goes through. The allow-list is
 * NOT "/auth" (half of /auth manages credentials for an existing identity);
 * it names the ceremony paths one by one. Off until bound: a forgetting surface stays permissive.
 */
/**
 * EXACT MATCHES. One route each, and nothing beneath them.
 *
 * The list was matched with `startsWith` throughout, and review found what that quietly conferred:
 * `/auth/verify-email` also exempted `/auth/verify-email/resend`, which is a different route with
 * a different meaning — the server protects it and sends mail to the CURRENT session's address.
 * An onboarding page left open while another tab signed in could press resend and send
 * verification mail for that other account. A prefix is a decision about every route that will
 * ever live below it, including the ones nobody has written yet, so it has to be asked for.
 */
const OWNER_FREE_EXACT = [
  "/hello",
  "/version",
  "/health",
  "/auth/login",
  "/auth/register",
  "/auth/refresh",
  "/auth/logout",
  // The web's sign-out door: its retry after a refused press must still leave a blocked client.
  SIGN_OUT_PATH,
  "/auth/verify-email",
  // "Send a new link" on the open sign-up, before any session: it names its own address and proves it with the
  // password in its body. Never `/auth/verify-email/resend`, which mails the session's address (see above).
  "/auth/verify-email/resend-public",
  "/auth/password/reset",
  "/auth/password/reset/complete",
  // The sign-in ceremony's second factor. VERIFY only — enrolment and generation are account
  // management and stay gated; see the header.
  "/auth/2fa/totp/verify",
  "/auth/2fa/recovery-codes/verify",
  // The invitation's redeem: it spends the token in its body and writes no cookie. Never `/pair`'s family.
  "/pair/redeem",
  "/pair/state",
] as const;

/**
 * PREFIX MATCHES, asked for by name. One entry, and it earns it: the WebAuthn assertion is two
 * routes (`/options` and `/verify`) that are one ceremony, and both must be reachable by somebody
 * who has no confirmed account yet because they are signing in.
 */
const OWNER_FREE_PREFIXES = [
  "/auth/2fa/webauthn/assert/",
] as const;

/*
 * `/auth/session` is NOT on that list any more; the removal is the point:
 * it is two requests wearing one path. The front door asks it whether this
 * browser holds a session at all — before anybody could be bound; that call
 * passes `ceremony: true`. Six ordinary shell reads ask it for the
 * signed-in person's details, and a path-wide exemption handed all six the
 * other account's answer — they are gated like every other account read.
 * The flag is on the REQUEST so the exemption is asked for by name and
 * greppable, not a property the route confers on everybody.
 */

/**
 * What this client is speaking for — a single nullable `expectedOwner`
 * conflated states needing opposite defaults. `public`: marketing pages,
 * /login, unasking tests — every request goes, but for an account request
 * under a sign-out the server never confirmed. `pending`: a shell is up and
 * the server has not answered; `null` said this too, so a deep-linked pane
 * over a warm mirror for A passed every check while another tab established
 * B. `bound`: the server named the account. `blocked`: a sign-out the
 * server did not confirm. A named shell is never `public` — `pending` fails
 * closed like `bound`; the window is one round trip.
 */
type OwnerBinding =
  | { kind: "public" }
  | { kind: "pending"; owner: string | null }
  | { kind: "bound"; owner: string }
  | { kind: "blocked" };

let binding: OwnerBinding = { kind: "public" };

/**
 * BIND this client to an account — called with the id `GET /auth/session` returned, from the one
 * classifier that reads it (`session-outcome.ts`). `null` returns it to `public`, which is what a
 * server-CONFIRMED sign-out does.
 */
let boundFamily: string | null = null;

export function bindApiOwner(accountId: string | null, familyId = readSessionFamily()): void {
  if (!accountId || (binding.kind === "bound" && binding.owner !== accountId)) forgetBootstrap();
  if (!accountId || (binding.kind === "bound" && (binding.owner !== accountId || boundFamily !== familyId))) dropBootstrap("binding");
  boundFamily = accountId === null ? null : familyId;
  binding = accountId === null ? { kind: "public" } : { kind: "bound", owner: accountId };
}

export function boundApiFamily(owner: string): string | null {
  return boundApiOwner() === owner ? boundFamily : null;
}

function sessionFamilyHolds(family: string | null): boolean {
  const current = readSessionFamily();
  // A tab confirmed against a pre-upgrade cookie jar can first see the marker on renewal.
  return current === null || current === family;
}

/**
 * A SHELL IS MOUNTING and nobody has confirmed it yet. `owner` is the account the shell already
 * believes it is for — the marker a warm open read to choose its mirror — or `null` on a cold
 * load, where the confirm is the first thing that will know.
 *
 * Never widens: a client already `bound` or `blocked` stays where it is, so a remount cannot
 * downgrade a confirmed shell into a pending one, and a pending call cannot undo a failed
 * sign-out's block.
 */
export function pendApiOwner(owner: string | null): void {
  if (binding.kind === "bound" || binding.kind === "blocked") return;
  binding = { kind: "pending", owner };
}

/**
 * A SIGN-OUT WAS ASKED FOR AND THE SERVER DID NOT CONFIRM IT. Fail closed until somebody signs in
 * again: the account surfaces refuse, and only the ceremony — including the retry of the logout
 * itself, and the sign-in that follows — still goes out.
 */
export function blockApiOwner(): void {
  forgetBootstrap();
  dropBootstrap("blocked");
  binding = { kind: "blocked" };
}

/** What this client is speaking for, for a surface that needs to say so. */
export function boundApiOwner(): string | null {
  return binding.kind === "bound" ? binding.owner : null;
}

export interface EnrollmentExpectation {
  expectedOwner: string;
  expectedFamily: string;
  mayProceed(): boolean;
}

/** Capture the server-confirmed enrollment before handing control to a factor prompt. */
export function captureEnrollment(owner: string, family: string | undefined): EnrollmentExpectation {
  const marker = readOwnerMarker();
  if (!family || readSessionFamily() !== family || marker.kind === "signed-out"
    || (marker.kind === "account" && marker.id !== owner)) throw ownerRefusal("mismatch");
  if (binding.kind === "public") {
    bindApiOwner(owner, family);
    rememberOwner(owner);
  }
  if (boundApiFamily(owner) !== family || readOwner() !== owner) throw ownerRefusal("mismatch");
  const captured = binding;
  return {
    expectedOwner: owner,
    expectedFamily: family,
    mayProceed: () => binding === captured && readOwner() === owner && readSessionFamily() === family,
  };
}

/** The whole state, for the tests and guards that reason about the four cases. */
export function apiOwnerBinding(): OwnerBinding {
  return binding;
}

/**
 * Does the browser still hold the session this client is speaking for?
 *
 * `absent` and `signed-out` both answer NO for anything but `public` (which answers NO to
 * `signed-out` alone: the jar's reserved word needs no binding to mean it), and that is the correction
 * review forced twice: absence used to read as silence everywhere, and a sign-out whose server
 * call failed erased the marker while leaving the session alive. A client that has been told
 * there is an account here — confirmed or not — and cannot see it named is a client that can no
 * longer prove anything, which is the moment to stop rather than the moment to trust.
 */
export function apiOwnerHolds(path: string, opts: { ceremony?: boolean } = {}): boolean {
  return apiOwnerVerdict(path, opts) === "holds";
}

/**
 * WHY it does not hold, in the three states a person can actually be in.
 *
 * One boolean answered all three with one sentence, and that sentence named the rarest of them:
 * a browser whose marker had gone told its owner they were signed in to a DIFFERENT account —
 * false for anyone with one account, and the state they were really in had no way out but a
 * fresh sign-in. `absent` is silence and heals on the next page load (`GET /auth/session` mints
 * the marker again); `signed-out` is a sign-out this browser asked for and the server did not
 * confirm; `mismatch` is the genuine case. The refusal each earns is {@link ownerRefusal}.
 */
export type OwnerVerdict = "holds" | "absent" | "signed-out" | "mismatch";

export function apiOwnerVerdict(
  path: string, opts: { ceremony?: boolean; signingOutOf?: string } = {},
): OwnerVerdict {
  if (opts.ceremony === true) return "holds";
  if (OWNER_FREE_EXACT.some((p) => path === p)) return "holds";
  if (OWNER_FREE_PREFIXES.some((p) => path.startsWith(p))) return "holds";
  if (opts.signingOutOf !== undefined && signingOutPasses(path, opts.signingOutOf)) return "holds";
  /*
   * A PAGE THAT NEVER BINDS THE CLIENT, OVER A SIGN-OUT THE SERVER NEVER CONFIRMED. The jar still carries
   * the previous person's cookies, and an account request from here answers for them: `/join`, one link
   * from the sign-in page that finishes such a sign-out, read their session and mailboxes and generated
   * their recovery codes. Under the reserved word only the two lists above (the sign-out door, sign-in,
   * registration, the address confirmation, an invitation's redeem) and the front door's ceremony still leave.
   */
  if (binding.kind === "public") return readOwnerMarker().kind === "signed-out" ? "signed-out" : "holds";
  // The binding's own name for a sign-out the server did not confirm — the same state the
  // reserved cookie word carries, reached from this module instead of from the jar.
  if (binding.kind === "blocked") return "signed-out";
  const marker = readOwnerMarker();
  if (marker.kind === "absent") return "absent";
  if (marker.kind === "signed-out") return "signed-out";
  const expected = binding.owner;
  return (expected === null || marker.id === expected)
    && (binding.kind !== "bound" || sessionFamilyHolds(boundFamily)) ? "holds" : "mismatch";
}

/**
 * THE SIGN-OUT PRESS'S OWN WAKE ROW, under the pending marker the press wrote first: one path, the
 * reserved word in the jar, and a client bound (or pending) to the account the jar named at the press.
 * Anything else gets the ordinary verdict, so no call goes out under a session this client is not bound to.
 */
function signingOutPasses(path: string, account: string): boolean {
  if (!path.startsWith("/push/subscriptions/")) return false;
  if (readOwnerMarker().kind !== "signed-out") return false;
  return (binding.kind === "bound" || binding.kind === "pending") && binding.owner === account;
}

/**
 * The answer names the account it was for. `AF-RESPONSE-NOT-OWNER-BOUND`:
 * a switch inside a single request's flight leaves every browser
 * observation unchanged, so the server answers directly —
 * `X-Ohmail-Account`, always server-derived, never a query parameter, body
 * field or inbound header. Absence is a refusal on an authenticated read;
 * absent by design where there is no account subject. On
 * {@link credentialRoutes} a disagreement is the NEW owner (the server 409s
 * succeeded); absence there means nothing was established.
 */
const OWNER_HEADER = "X-Ohmail-Account";

/**
 * The requirement is negotiated, never assumed and never inferred. Requiring the header unconditionally is right for the
 * hosted product and wrong for every other install — a self-host on an older server or a header-stripping proxy would have
 * every authenticated read refused. So the server SAYS whether it names its answers (`/hello`), and this client requires the
 * header only where advertised. Never inferred from having seen one: that makes the requirement depend on request order and
 * lets one legitimately account-free answer switch it off. Three states: `true` — advertised, absence refuses; `false` —
 * answered and not advertised, absence admitted and the residual disclosed on screen (`AboutSection`), never silent; `null` —
 * nobody asked or `/hello` failed, admits and says nothing (a network blip must not switch the requirement off). A WRONG name
 * is wrong in all three: negotiation governs absence only.
 */
let accountHeaderAdvertised: boolean | null = null;

/**
 * `/hello` said whether this server names the account it answers for.
 *
 * The ONLY caller is `serverHello()`, and that is the whole design: see the block above. Passing
 * `null` returns the client to "nobody has asked", which is what a fresh test wants.
 */
export function setAccountHeaderCapability(advertised: boolean | null): void {
  accountHeaderAdvertised = advertised;
}

/** What the server said, for the guard and for the surface that discloses the residual. */
export function accountHeaderCapability(): boolean | null {
  return accountHeaderAdvertised;
}

/**
 * The routes where the header names the CREDENTIAL's account rather than a session's.
 *
 * Exactly the set the server's contract names, written out rather than derived from a prefix: a
 * prefix would silently enrol every route added below it into "a disagreement here is the new
 * owner", which is the one conclusion that must never be reached by default.
 */
/**
 * The census paths that only ever CLEAR the jar. A cleared session establishes nothing, so a
 * header on one of these names an account that is on its way out — never a new owner.
 */
const CLEARS_ONLY = ["/auth/logout", SIGN_OUT_PATH, "/account"] as const;

/**
 * Derived from the census, not remembered — and the derivation is the correction. The first
 * version was the set of routes that RESOLVE A CREDENTIAL, and three of them write no browser
 * cookie at all (`/auth/desktop-claim` and `/oauth/token` answer native tokens; `/pair/redeem`
 * returns none by design) — a header adopted from one of those rewrites the marker to name an
 * account whose session this browser does not hold. The question is "did this response
 * ESTABLISH a session in this browser": the cookie-writer census minus the two clear-only
 * paths, held to the server's own routes by `cookie-writer-census.test.ts`.
 */
const credentialRouteSet = (): readonly string[] =>
  COOKIE_WRITING_PATHS.filter((p) => !(CLEARS_ONLY as readonly string[]).includes(p));

/** The routes on which a header disagreeing with the cookie is a sign-in, for the guard to read. */
export function credentialRoutes(): readonly string[] {
  return credentialRouteSet();
}

/**
 * A response that could not say it was ours. Distinct from {@link ownerRefusal} on purpose: those
 * one means the BROWSER stopped naming us before or after the request, and this one means the
 * SERVER did not name us in the answer. A reader that conflates them cannot tell "the jar changed"
 * from "the answer was somebody else's", and only the second is evidence of the in-flight switch.
 */
function responseNotOurs(): ApiError {
  return new ApiError(
    0,
    "response_not_owner_bound",
    /*
     * SAYS WHAT HAPPENED, NOT WHAT IS HAPPENING NEXT. This read "Checking who is signed in",
     * which described work nothing starts: {@link reResolveApiOwner} withdraws the confirmation
     * and that is all — the next confirm comes from the shell's own ladder, on its own schedule,
     * and on a surface that has none it never comes at all. A sentence promising a check that is
     * not running is the same kind of claim as a comment describing code that is not there.
     */
    said(
      "refusedNotOurs",
      "That answer was for another account, so it was discarded. Reload the page.",
    ),
    undefined,
    { coded: false },
  );
}

/**
 * THE CONFIRMATION IS WITHDRAWN — back to `pending` for the SAME account, never to `public`.
 *
 * A refused answer is not evidence that this window belongs to somebody else; it is evidence that
 * we can no longer prove it belongs to us. `pending` keeps failing closed on an absent or
 * signed-out marker and lets the next confirm settle which account it is, which is the same
 * posture a warm open takes. Going to `public` would open every door on the way out.
 */
export function reResolveApiOwner(): void {
  if (binding.kind === "bound") binding = { kind: "pending", owner: binding.owner };
}

/**
 * Read the header's verdict on one answer. Throws to refuse; returns to admit.
 *
 * `seen === undefined` means the request never reached a server (offline, unconfigured), which is
 * a different failure and already thrown by the caller.
 */
function checkAnswerOwner(
  path: string, seen: string | null | undefined, ceremony: boolean, family?: string,
): void {
  if (seen === undefined) return;

  if (credentialRouteSet().includes(path)) {
    if (seen === null) return;              // established nothing — never "still you"
    bindApiOwner(seen, family);
    if (family === undefined) rememberOwner(seen); // the exchange already proved who owns the session
    clearAccountErased();                   // a sign-in lifts an erased-account wall
    return;
  }

  // An anonymous endpoint has no account subject and no header; asking it to name one would
  // refuse `/hello` on every signed-in browser. The ceremony flag says the same for a request
  // whose whole purpose is to find out who this is.
  if (ceremony) return;
  if (OWNER_FREE_EXACT.some((p) => path === p)) return;
  if (OWNER_FREE_PREFIXES.some((p) => path.startsWith(p))) return;

  // `public`, and a cold `pending` that does not yet know which account, have nothing to compare.
  // Neither is a window with somebody's mail in it — a named shell is never `public`, and a warm
  // open names its account before it renders.
  const expected = binding.kind === "bound" ? binding.owner
    : binding.kind === "pending" ? binding.owner
    : null;
  if (expected === null) return;

  if (seen === null) {
    /*
     * ABSENCE, WHICH IS THE NEGOTIATED HALF. Where the server advertises the header, an answer
     * that cannot say whose it is leaves this client unable to prove anything, and that is the
     * moment to stop. Where it does not advertise it, absence is the ordinary shape of every
     * answer that server gives, and refusing would refuse the whole product — so the client
     * behaves as it did before the header existed, and the surface says so out loud.
     */
    if (accountHeaderAdvertised !== true) return;
    reResolveApiOwner();
    throw responseNotOurs();
  }

  // A WRONG NAME IS WRONG WHETHER OR NOT IT WAS PROMISED. Nothing is negotiated here.
  if (seen !== expected) {
    reResolveApiOwner();
    throw responseNotOurs();
  }
}

/** The client could not read an answer. The server may have received the request. */
function offlineError(): ApiError {
  return new ApiError(
    0, OFFLINE_CODE, said("refusedOffline", "We could not reach ohmail. Check your connection and try again."),
  );
}

/** Writes this client has sent, for the access door's join rule (`accessRead`). */
let writesSent = 0;

/** Only share the transport. Each caller still checks ownership and handles renewal itself. */
const pendingReads = new Map<string, Promise<Response>>();
let readingFor: OwnerBinding | undefined;
let changing = 0;

function sendRequest(
  url: string, init: RequestInit | undefined, send: () => Promise<Response>,
): Promise<Response> {
  const path = apiPathOf(url);
  if (path === null) return send();
  if (isPress(init) || path === "/sync" || path === "/sync/snapshot") {
    // A read started during a write or a mirror pull can predate its answer.
    pendingReads.clear();
    changing++;
    return send().finally(() => { changing--; });
  }
  if (changing || binding.kind !== "bound" || !sessionMayAsk() || init?.signal || init?.body != null
    || !(path === "/calendar/settings" || path === "/consent" || path === "/screener"
      || path === "/screener/unscreened" || /^\/mailboxes\/[^/]+\/profile-import$/.test(path))) {
    return send();
  }
  if (readingFor !== binding) {
    pendingReads.clear();
    readingFor = binding;
  }
  const key = JSON.stringify([
    url, binding.owner, boundFamily, readSessionFamily(), sessionMints(), jarMark(),
    { ...init, headers: Array.from(new Headers(init?.headers).entries()) },
  ]);
  const held = pendingReads.get(key);
  if (held) return held.then((response) => response.clone());
  const request = send().finally(() => {
    if (pendingReads.get(key) === request) pendingReads.delete(key);
  });
  pendingReads.set(key, request);
  // Let every pending clone run before the first caller can consume the body.
  return request.then((response) => response);
}


/**
 * One request. Returns the parsed body, or throws {@link ApiError}.
 *
 * 204 answers `undefined` — the sign-out door and `/auth/refresh` (cookie branch) both use it,
 * and `res.json()` on an empty body throws.
 */
export async function api<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  if (opts.expectedOwner === null) throw ownerRefusal("absent");
  // THE RESUME LANE (`shell/resume-lane.ts`), before every wait and question below: a read it held
  // asks them all after its wait. Its slot is given back at the first answer, not after a retry.
  if (starting() && !opts.asked && !opts.ceremony && (opts.method ?? "GET") === "GET") {
    const paint = afterFirstPaint(path);
    if (paint) await paint;
  }
  const entry = webLane.enter({
    path,
    free: (opts.method ?? "GET") !== "GET" || writesSessionCookies(path) || path === SIGN_OUT_PATH
      || (path === "/account/access" && starting()),
    urgent: opts.ceremony === true,
    asked: opts.asked === true,
    signal: opts.signal ?? null,
  });
  let ticket: LaneTicket;
  if (entry instanceof Promise) {
    try {
      ticket = await entry;
    } catch {
      throw offlineError();   // aborted while held: as its fetch would have failed
    }
  } else {
    ticket = entry;
  }
  try {
    return await admitted<T>(path, opts, ticket);
  } finally {
    ticket.done(false);
  }
}

async function admitted<T>(path: string, opts: RequestOptions, ticket: LaneTicket): Promise<T> {
  // A renewal of this tab in flight is waited for first (bounded, never throws), else one another tab
  // is making (`otherTabRenewalSettled`): a request beside it carries the access token the rotation
  // replaces. Not on any `ceremony` request (the session read, the OAuth authorize calls; one overtaken
  // is recovered below), a cookie-writing one (the lock orders those), nor a path that never renews.
  // Everything after the wait reads the settled jar.
  if (opts.ceremony !== true && mayRefreshFor(path) && !writesSessionCookies(path)) {
    if (refreshInFlight()) await refreshSettled();
    else await otherTabRenewalSettled();
  }
  /*
   * NOTHING LEAVES A TAB WHOSE SESSION IS OVER, except what can end that state.
   *
   * Measured: a browser with a dead session asked `/mailboxes`, `/screener` and `/consent` about
   * twice a second for more than eight minutes — every poller answering its own 401 with another
   * ask, and each of those starting a refresh that was refused the same way. The refusal here is
   * the one the server would have sent, so every caller's error path is the path it already has;
   * what changes is that no byte leaves and no refresh starts. The way back is the schedule
   * `markSessionDead` armed, plus the revival every surface already subscribes to.
   */
  if (!sessionMayAsk() && !healablePath(path, opts.ceremony === true)) {
    throw new ApiError(401, SESSION_ENDED_REFUSAL_CODE, said("refusedSessionEnded", "You are signed out in this browser. Sign in again."));
  }
  /* What the boundary is asked with. The sign-out press's pass rides here and never into the recovery's
     `whose` below: a refusal of that DELETE starts no renewal under the pending sign-out. */
  const held = {
    ...(opts.ceremony === true ? { ceremony: true } : {}),
    ...(opts.signingOutOf !== undefined ? { signingOutOf: opts.signingOutOf } : {}),
  };
  const whose = (boundary: typeof held): OwnerVerdict => {
    const verdict = apiOwnerVerdict(path, boundary);
    if (verdict === "holds" && opts.expectedFamily !== undefined && !sessionFamilyHolds(opts.expectedFamily)) {
      return "mismatch";
    }
    if (verdict === "holds" && opts.expectedOwner !== undefined && boundApiOwner() !== opts.expectedOwner) {
      return "mismatch";
    }
    return verdict;
  };
  /** Refuse with the sentence this state has earned — see {@link ownerRefusal}. */
  const mustHold = (): void => {
    const verdict = whose(held);
    if (verdict !== "holds") throw ownerRefusal(verdict);
  };
  // BEFORE the request and AGAIN after it. The first stops a call being made under somebody
  // else's session; the second stops an answer being handed back when the jar changed while it
  // was in flight. Both are the same question — see {@link apiOwnerHolds}.
  mustHold();
  // Every write this client sends moves the access door's join stamp (`accessRead`).
  if ((opts.method ?? "GET") !== "GET") {
    writesSent += 1;
    dropBootstrap("write");
  } else if (starting() && !opts.asked && !opts.signal && (path !== "/auth/session" || opts.ceremony)) {
    const initial = await firstRead(path);
    if (initial !== undefined) {
      mustHold();
      ticket.done(true);
      return initial as T;
    }
  }

  /*
   * A cookie-writing request takes the lock, and does not recover under it.
   * The lock is here, not on the `auth` methods: the census sits beside the
   * other path lists, and the lock lives in the function that owns the
   * recovery path. No refresh-and-retry while holding it: Web Locks are not
   * reentrant — `resumeSession()` asks for this same name, so a recoverable
   * failure inside a ceremony queued the tab behind its own grant and hung
   * `auth.logout` before its cleanup ran. Refusing to recover loses nothing:
   * every census path forbids refresh or a second attempt is wrong on its own terms.
   */
  /*
   * WHO THE SERVER SAYS IT ANSWERED FOR, per call. An out-parameter rather than module state,
   * because module state would be read by whichever request finished last — and the sequence
   * this exists to catch is precisely two requests overlapping.
   */
  const ceremony = opts.ceremony === true;

  /*
   * The same question after the answer, with ONE state admitted: a clears-only answer (`DELETE
   * /account`) expires `tf_owner` itself, so the marker's absence afterwards is that answer's own
   * effect, not a jar that moved in flight — the lock below is held across it, and the header check
   * still names whose account the answer was for. Refused, a completed erasure read "this browser
   * has lost the name of the account": no wipe, no receipt.
   */
  const answerHolds = (): void => {
    const verdict = whose(held);
    if (verdict === "absent" && (CLEARS_ONLY as readonly string[]).includes(path)) return;
    if (verdict !== "holds") throw ownerRefusal(verdict);
  };

  if (writesSessionCookies(path)) {
    const factor = path === "/auth/2fa/totp/activate" || path === "/auth/2fa/webauthn/register/verify";
    const captured = binding;
    return withSessionCookieLock(async () => {
      if (factor || opts.expectedOwner !== undefined || opts.expectedFamily !== undefined) mustHold();
      if (opts.mayProceed?.() === false || (factor && (captured !== binding
        || (opts.expectedFamily !== undefined && readSessionFamily() !== opts.expectedFamily)))) {
        throw ownerRefusal("mismatch");
      }
      const seen: { account?: string | null } = {};
      const answer = await hearing<T>(path, opts, seen, ticket);
      let confirmedFamily: string | undefined;
      if (factor) {
        if (binding !== captured) throw ownerRefusal("mismatch");
        const session = (answer as { session?: AuthenticatedSession } | null)?.session;
        if (session !== undefined || opts.expectedFamily !== undefined) {
          confirmedFamily = confirmedEnrollmentFamily(session, seen.account, opts.expectedOwner, opts.expectedFamily);
          if (confirmedFamily === undefined) throw ownerRefusal("mismatch");
        } else {
          answerHolds();
        }
      } else {
        answerHolds();
      }
      checkAnswerOwner(path, seen.account, ceremony, confirmedFamily);
      return answer;
    }, path === SIGN_OUT_PATH ? {
      waitMs: SIGN_OUT_LOCK_WAIT_MS, unlockedAfterWait: true,
    } : {});
  }

  if (opts.mayProceed?.() === false) throw ownerRefusal("mismatch");
  const helloOwner = path === "/hello" ? readOwner() : null;
  const mintsAtSend = sessionMints();
  const jarAtSend = jarMark();
  try {
    const seen: { account?: string | null } = {};
    const answer = await hearing<T>(path, opts, seen, ticket);
    mustHold();
    checkAnswerOwner(path, seen.account, ceremony);
    if (helloOwner && helloOwner === readOwner() && binding.kind !== "blocked") {
      const hello = answer as Partial<import("./hello").ServerHello> | null;
      if (hello?.product === "ohmail" && typeof hello.needsSetup === "boolean") {
        noteBootstrap(helloOwner, hello.features?.bootstrap === 1);
      }
    }
    return answer;
  } catch (err) {
    // ONE refresh, ONE retry. The access cookie lives fifteen minutes and nothing renewed it,
    // so this is the ordinary state of any tab left open — see `session-refresh.ts`, and note
    // that a stale `tf_csrf` surfaces as 403 `csrf_failed` rather than 401.
    if (!(err instanceof ApiError)) throw err;
    if (opts.noRefresh || !isRecoverable(err.status, err.code) || !mayRefreshFor(path)) throw err;
    /*
     * Asked BEFORE the refresh, not only after it. `resumeSession()`
     * rotates whatever session the jar currently holds; with the recheck
     * only after it, a request that left under A and came back recoverable
     * while another tab established B went on to rotate and extend B's
     * session from a stale A tab. No byte returned, and worse: the rotation
     * consumes B's refresh token, so B's own tab can present a consumed one
     * and be read as reuse. Cheap, because the answer is already wrong by
     * then: a request this client may no longer make gets no recovery attempt on somebody else's credential.
     */
    mustHold();
    // Renewed since this left (`sessionMints`; another tab's past the jar it left on, `staleJar`): the new
    // jar is the remedy, not another rotation. The same question rides into the lock: its wait is long
    // enough for another account to sign in.
    const retryOwner = (): OwnerVerdict => opts.mayProceed?.() === false ? "mismatch"
      : whose(opts.ceremony === true ? { ceremony: true } : {});
    const resumed = sessionMints() !== mintsAtSend
      ? "resumed" : await resumeSession({
        mayProceed: () => retryOwner() === "holds", staleJar: jarAtSend,
        expectedFamily: opts.expectedFamily,
        expectedAccount: opts.expectedFamily === undefined ? undefined : opts.expectedOwner ?? undefined,
      });
    if (resumed === "unavailable") throw sessionUncheckedError();
    if (resumed !== "resumed") throw retryOwner() === "mismatch" ? ownerRefusal("mismatch") : err;
    // The refresh rewrites the whole jar, so the question has to be asked again before the
    // retry: a refresh that landed as a different account must not be retried as this one.
    mustHold();
    // A new suggestion attempt belongs to its caller, which can check the current grant.
    if (path === SUGGESTION_PATH && opts.method === "POST") throw err;
    // A second failure is the real answer: the caller sees the refused request, not a loop.
    if (opts.mayProceed?.() === false) throw ownerRefusal("mismatch");
    const seenAgain: { account?: string | null } = {};
    const retried = await hearing<T>(path, opts, seenAgain);
    mustHold();
    // The retry is a fresh answer and gets the fresh answer's check. A recovery rotates the
    // session, so this is the arm where the account behind the cookie is most likely to have
    // moved between the two attempts.
    checkAnswerOwner(path, seenAgain.account, ceremony);
    return retried;
  }
}

function confirmedEnrollmentFamily(
  session: AuthenticatedSession | undefined,
  account: string | null | undefined,
  owner: string | null | undefined,
  enrollmentFamily: string | undefined,
): string | undefined {
  const family = session?.familyId;
  if (owner && enrollmentFamily && family && family !== enrollmentFamily
    && account === owner && session?.status === "authenticated" && session.user?.accountId === owner
    && readOwner() === owner && readSessionFamily() === family) return family;
  return undefined;
}

/**
 * A RENEWAL THAT MET A FAULT (a 5xx, the network) learned nothing about the session. The ENGINE's
 * transport answers it as the desktop's door does (`cloud-auth.ts` `offlineResponse`): 503
 * `offline_read_only`, because its outbox keeps the press and sends it again after the next
 * renewal. `api()` keeps nothing, so its caller gets `session_unchecked`, whose sentence promises no
 * re-send. A renewal the server REFUSED is still the refusal on both.
 */
const RENEWAL_UNAVAILABLE = {
  code: "offline_read_only",
  message: "the session could not be renewed right now, so this waits and is sent again once it is",
} as const;

/** `api()`'s renewal fault: nothing kept, nothing sent again. `/approve` says its reload sentence. */
export const SESSION_UNCHECKED = "session_unchecked";

function sessionUncheckedError(): ApiError {
  return new ApiError(503, SESSION_UNCHECKED, "Your sign-in could not be checked just now. Try again in a moment.",
    undefined, { coded: true, retryable: true });
}

function renewalUnavailableResponse(): Response {
  return new Response(JSON.stringify({ error: { ...RENEWAL_UNAVAILABLE, retryable: true } }), {
    status: 503, headers: { "content-type": "application/json" },
  });
}

/**
 * A PRESS NO SERVER JUDGED, KEPT FOR ITS OWN ACCOUNT: `not_signed_in`, which the engine keeps under
 * its key and never counts (`UNJUDGED_WRITE_CODES`), with the reason in the reader's words — the
 * `sync` catalogue's, the outbox's own, outside the first screen's cut. A renewal the server refused
 * (the session may come back from another tab), or another tab's sign-in to a different account;
 * never the renewal fault's sentence. A read keeps its own answer.
 */
const KEPT_PRESS = {
  ended: ["keptSessionEnded", "This browser's session ended. The change is kept and sent once you sign in again."],
  switched: ["keptAccountSwitched",
    "Another tab signed in to a different account. The change is kept and sent once this account is signed in again."],
} as const;

function keptPressResponse(why: keyof typeof KEPT_PRESS): Response {
  const [key, english] = KEPT_PRESS[why];
  const message = activeTranslator("sync")?.(key) || english;
  return new Response(JSON.stringify({ error: { code: "not_signed_in", message, retryable: true } }), {
    status: 409, headers: { "content-type": "application/json" },
  });
}

/** The server refused this browser's renewal, and the account was not erased: a sign-in can bring it back. */
const sessionEnded = (): boolean => !sessionMayAsk() && accountErasedOwner() === null;

/** The jar still names an account for this path: this client's own, or another's. */
const namesAnAccount = (path: string): boolean => {
  const verdict = apiOwnerVerdict(path);
  return verdict === "holds" || verdict === "mismatch";
};

/** A press: anything but a read, which is the one request the adapter may ask twice. */
const isPress = (init?: RequestInit): boolean => (init?.method ?? "GET").toUpperCase() !== "GET";

/**
 * A press refused for a jar that now names ANOTHER account was refused for that jar, before any handler
 * ran (a 401 off the session, a 403 off the CSRF): kept for its own account. Anything else as it came.
 */
function refusedForAnotherAccount(first: Response, path: string, press: boolean): Response {
  if (!press || apiOwnerVerdict(path) !== "mismatch") return first;
  void first.body?.cancel().catch(() => undefined);
  return keptPressResponse("switched");
}

/**
 * THE ENGINE'S CREDENTIAL DOOR ON THE WEB. Every press, `/sync` page and body read the mirror makes
 * leaves through the adapter `shell/engine-config.ts` builds on this, so it makes `api()`'s one
 * recovery: a refusal only the lapsed access explains renews through the single refresh and is sent
 * ONCE more, unchanged but for the renewed jar's CSRF token — the same `Idempotency-Key`, so the
 * server reads one press. A refused renewal or a second refusal is the answer the caller sees.
 */
const BODY_READS = new Set(["/search", "/trash/window/search", "/screener/junk/search", "/img"]);
/** A list read (Trash, a folder) carries a person's words only with `q`; without them it stays a plain read. */
const LIST_READ = "/messages";

/** The list read's words, where it carries any: a read with them never puts them in a request path. */
function listWords(url: string, method: string, base: string): boolean {
  const split = url.indexOf("?");
  return method === "GET" && split >= 0 && url.startsWith(base) && url.slice(base.length, split) === LIST_READ
    && (new URLSearchParams(url.slice(split + 1)).get("q") ?? "").trim() !== "";
}

/** Change only the outgoing request. Scheduling, ownership and renewal still treat this as a read. */
function privateRead(url: string, method: string, base: string) {
  const split = url.indexOf("?");
  if (method !== "GET" || split < 0 || !url.startsWith(base)) return null;
  if (!BODY_READS.has(url.slice(base.length, split)) && !listWords(url, method, base)) return null;
  return { path: url.slice(0, split), body: { query: url.slice(split + 1) } };
}

/**
 * A SERVER OLDER THAN THE LIST FIELD answers its words in a body with 405: the list is read again without them (its
 * answer says no words were asked, and the list narrows what it holds), never with the words in the request path.
 */
async function sessionTransport(url: string, init?: RequestInit, owner?: string | null): Promise<Response> {
  const res = await sessionDoor(url, init, owner);
  if (res.status !== 405 || !API_BASE || !listWords(url, init?.method ?? "GET", API_BASE)) return res;
  void res.body?.cancel().catch(() => undefined);
  const split = url.indexOf("?");
  const query = new URLSearchParams(url.slice(split + 1));
  query.delete("q");
  return sessionDoor(`${url.slice(0, split)}?${query.toString()}`, init, owner);
}

async function sessionDoor(url: string, init?: RequestInit, owner?: string | null): Promise<Response> {
  const path = apiPathOf(url);
  const press = isPress(init);
  // Anonymous routes and storage uploads have no account answer.
  const expected = path !== null && !OWNER_FREE_EXACT.some((p) => path === p)
    && !OWNER_FREE_PREFIXES.some((p) => path.startsWith(p)) ? owner ?? null : null;
  const family = expected === null ? null : boundApiFamily(expected) ?? readSessionFamily();
  // The resume lane, as `api()` enters it; off the API base nothing enters. A read it held is
  // a request that waited: the identity questions below are asked again. The retry after a
  // renewal is not admitted again.
  // The engine marks the reads the person waits for (an open, an attachment, a search) `priority: "high"`.
  const entry = path === null ? null : webLane.enter({
    path: bootstrapLead(path), free: press || writesSessionCookies(path), asked: init?.priority === "high", signal: init?.signal ?? null,
  });
  const ticket = entry instanceof Promise ? await entry : entry;
  try {
    const read = API_BASE && privateRead(url, init?.method ?? "GET", API_BASE);
    if (read) {
      const headers = new Headers(init?.headers);
      headers.set("content-type", "application/json");
      init = withFreshCsrf({ ...init, headers, method: "POST", body: JSON.stringify(read.body), cache: "no-store" });
      url = read.path;
    }
    if (path === "/bootstrap") {
      // Keep the lead until the body and identity are accepted, even on a transport error.
      url = await bootstrapUrl(url, init?.signal, ticket);
      return await transported(url, init, path, press, null, expected, family);
    }
    return await transported(url, init, path, press, ticket, expected, family);
  } finally {
    if (path !== "/bootstrap") ticket?.done(false);
  }
}

async function transported(
  url: string, init: RequestInit | undefined, path: string | null, press: boolean, ticket: LaneTicket | null,
  expected: string | null, family: string | null,
): Promise<Response> {
  const holds = () => path !== null && apiOwnerHolds(path)
    && (expected === null || (readOwner() === expected && sessionFamilyHolds(family)));
  const syncRead = expected !== null && !press && (path === "/sync" || path === "/sync/snapshot" || path === "/bootstrap");
  const checked = (res: Response): Response => {
    const seen = res.headers.get(OWNER_HEADER);
    if (syncRead && (!holds() || sessionEnded())) {
      if (path === "/bootstrap") bootstrapStatus(expected, res.status);
      void res.body?.cancel().catch(() => undefined);
      throw new SyncAbortedError("the browser session changed while sync was in flight");
    }
    if (expected === null || (seen === expected && holds()) || (!res.ok && seen === null)) return res;
    void res.body?.cancel().catch(() => undefined);
    if (press) return keptPressResponse("switched");
    throw responseNotOurs();
  };
  if (expected !== null) {
    const headers = new Headers(init?.headers);
    headers.set(EXPECTED_ACCOUNT_HEADER, expected);
    if (family !== null) headers.set(EXPECTED_FAMILY_HEADER, family);
    init = { ...init, headers };
  }
  const renews = path !== null && mayRefreshFor(path) && !writesSessionCookies(path);
  // `api()`'s wait for a renewal in flight, this tab's or another's; a request that waited carries
  // the renewed jar's token. Another tab's wait that ended on a jar naming no account (a sign-out
  // elsewhere) changes nothing: the request goes as it would have without it, refused as it came.
  let waited = ticket?.waited === true;
  if ((renews || path === "/bootstrap") && refreshInFlight()) {
    await refreshSettled();
    waited = true;
  } else if ((renews || path === "/bootstrap") && path !== null) {
    waited = (await otherTabRenewalSettled() && namesAnAccount(path)) || waited;
  }
  if (syncRead && !holds()) throw new SyncAbortedError("the browser session changed before sync");
  if (waited && path !== null) {
    // A WAIT NEVER CHANGES WHICH ACCOUNT A REQUEST REACHES. Asked again after it, as `api()` asks
    // (`mustHold`): another tab may have signed in as somebody else meanwhile, and a press built for
    // A sent on B's jar was applied on B and then, retried, on A. Nothing is sent: a press is kept for
    // its own account (a refused renewal, another account's jar), a read meets the closed door or the fault.
    if (!sessionMayAsk() && !healablePath(path, false)) {
      return press && sessionEnded() ? keptPressResponse("ended") : sessionEndedResponse();
    }
    if (!holds()) {
      return press && apiOwnerVerdict(path) === "mismatch" ? keptPressResponse("switched") : renewalUnavailableResponse();
    }
  }
  if (expected !== null && !holds()) {
    if (press) return keptPressResponse("switched");
    throw ownerRefusal("mismatch");
  }
  const mintsAtSend = sessionMints();
  const jarAtSend = jarMark();
  let first: Response;
  try {
    const request = waited ? withFreshCsrf(init) : init;
    first = checked(await sendRequest(url, request, () => fetch(url, request)));
  } catch (err) {
    ticket?.done(false);
    throw err;
  }
  ticket?.done(true);
  if (!renews || path === null) return first;
  if (!isRecoverable(first.status, await refusalCodeOf(first))) return first;
  // `api()`'s two questions around its refresh: never renew, nor re-send, on another account's jar.
  if (!holds()) return refusedForAnotherAccount(first, path, press);
  // Asked again inside the lock, as `api()` asks: another account can sign in while it waits.
  const resumed = sessionMints() !== mintsAtSend
    ? "resumed" : await resumeSession({
      mayProceed: holds, staleJar: jarAtSend, expectedAccount: expected ?? undefined, expectedFamily: family ?? undefined,
    });
  if (resumed === "unavailable") {
    void first.body?.cancel().catch(() => undefined);
    return renewalUnavailableResponse();
  }
  if (resumed !== "resumed") {
    // Its own renewal refused: kept as a press held across one is; any other refusal as it came.
    if (!press || !sessionEnded()) return refusedForAnotherAccount(first, path, press);
    void first.body?.cancel().catch(() => undefined);
    return keptPressResponse("ended");
  }
  if (!holds()) return refusedForAnotherAccount(first, path, press);
  if (path === SUGGESTION_PATH && (init?.method ?? "GET").toUpperCase() === "POST") return first;
  void first.body?.cancel().catch(() => undefined);
  // A caller that gave up meanwhile (the outbox ends a write at its ceiling) is sent nothing more,
  // whatever the fetch below does with an aborted signal.
  if (init?.signal?.aborted) throw init.signal.reason ?? new DOMException("The operation was aborted.", "AbortError");
  const retry = withFreshCsrf(init);
  return checked(await sendRequest(url, retry, () => fetch(url, retry)));
}

registerSessionTransport(sessionTransport);

/** Scope cached picture bytes to this confirmed browser session, including its family. */
export function pictureSession(): object | null {
  return binding.kind === "bound" && apiOwnerVerdict("/img") === "holds" &&
    boundFamily !== null && boundFamily === readSessionFamily() ? binding : null;
}

/** Bind a picture to the current mailbox and keep its URL out of the request path. */
export function requestPicture(path: string, init?: RequestInit): Promise<Response> {
  if (!API_BASE || !path.startsWith("/img?")) throw new Error("The image service is unavailable.");
  return sessionTransport(API_BASE + path, init, boundApiOwner());
}

/** The API path a transport URL names, or `null` for anything off this client's base (storage PUTs). */
function apiPathOf(url: string): string | null {
  if (!API_BASE || !url.startsWith(API_BASE)) return null;
  const path = url.slice(API_BASE.length).split("?")[0]!;
  return path.startsWith("/") ? path : null;
}

/** The refusal's code, read off a copy so the caller still reads the body; a 401 and a 403 need it. */
async function refusalCodeOf(res: Response): Promise<string | undefined> {
  if (res.status !== 401 && res.status !== 403) return undefined;
  try {
    const code = ((await res.clone().json()) as { error?: { code?: unknown } } | null)?.error?.code;
    return typeof code === "string" ? code : undefined;
  } catch {
    return undefined;
  }
}

/** The same request under the jar the renewal wrote: its CSRF token replaces the lapsed one. */
function withFreshCsrf(init?: RequestInit): RequestInit | undefined {
  const token = csrfToken();
  if ((init?.method ?? "GET").toUpperCase() === "GET" || token === null) return init;
  const headers = new Headers(init?.headers);
  headers.set("x-csrf-token", token);
  return { ...init, headers };
}

/**
 * A ceremony that writes session cookies takes the origin-wide lock. A refresh rewrites the whole cookie jar and so does
 * every one of these; until now only the refresh asked — `inFlight` is module state, so a refresh in another tab was
 * invisible and its reply could land after a completed ceremony and restore the previous account. On the METHODS, not the
 * screens: `LoginScreen` once took the lock around its three factor calls, fixing the sign-in and nothing else — a rule
 * every screen has to remember is a rule the next screen forgets. The census is the calls whose route reaches
 * `sessionCookies`, `enrollmentCookies` or `clearSessionCookies` — the first hand-written list was wrong both ways (it
 * wrapped two step-up verdicts that write NO cookie, hanging the prompt under the non-reentrant lock, and omitted
 * `account.erase`). Not on it: reads, the two OPTIONS calls, and the step-up verdicts.
 */
const COOKIE_WRITING_PATHS = [
  "/auth/register",              // enrollmentCookies
  "/auth/verify-email",          // enrollmentCookies / sessionCookies
  "/auth/login",                 // sessionCookies on the enrollment arm
  "/auth/logout",                // clears the jar
  SIGN_OUT_PATH,                 // clears the jar — the web's sign-out
  "/auth/2fa/totp/verify",       // sessionCookies
  "/auth/2fa/recovery-codes/verify",
  "/auth/2fa/webauthn/assert/verify",
  "/auth/2fa/totp/activate",     // promotes an enrolment to a full session
  "/auth/2fa/webauthn/register/verify",
  "/account",                    // DELETE answers clearSessionCookies() — see `auth.erase`
] as const;

/** Does this request write or clear session cookies? The census above, by exact path. */
function writesSessionCookies(path: string): boolean {
  return COOKIE_WRITING_PATHS.some((p) => path === p);
}

/**
 * The census, for the test that DERIVES it from the server's own route table
 * (`cookie-writer-census.test.ts`) instead of trusting this list. Exported for that alone: the
 * first version of this list was written from memory and was wrong in both directions, and a
 * comment cannot notice when a route is added on the other side.
 */
export function cookieWritingPaths(): readonly string[] {
  return COOKIE_WRITING_PATHS;
}

/**
 * The refusal, as an `ApiError` so every existing caller's error path renders it. `status: 0`
 * puts it beside `api_unconfigured` and `coded: false` keeps it out of every classifier that
 * keys on the API's envelope — the session classifier above all: this is a statement about
 * which account the client is for, never a verdict about a session.
 *
 * THREE STATES, THREE CODES, THREE SENTENCES. One sentence for all three told a single-account
 * person about a second account that does not exist, and named no way out of the state they
 * were in. Distinct codes so a surface can do better than the text.
 */
const OWNER_REFUSALS: Readonly<Record<Exclude<OwnerVerdict, "holds">, readonly [string, string]>> = {
  absent: [
    "owner_absent",
    "This browser has lost the name of the account this window is for. Reload the page and it comes back.",
  ],
  "signed-out": [
    "owner_signed_out",
    "A sign-out was asked for on this browser and not confirmed. Sign in again to use this window.",
  ],
  mismatch: [
    "owner_mismatch",
    "This window is signed in to a different account than this browser now holds.",
  ],
};

function ownerRefusal(verdict: Exclude<OwnerVerdict, "holds">): ApiError {
  const [code, message] = OWNER_REFUSALS[verdict];
  return new ApiError(0, code, message, undefined, { coded: false });
}

/**
 * THE CLOSED DOOR'S OWN REFUSAL — ohmail's word for a session that is over, with the status the
 * server would have answered, so every classifier above reads exactly what it reads from the wire.
 */
export const SESSION_ENDED_REFUSAL_CODE = "session_ended";

/**
 * MAY THIS PATH STILL BE ASKED WITH THE SESSION CONFIRMED DEAD? — the sign-in ceremony and the
 * refresh, and nothing else.
 *
 * It reads the SAME two lists {@link apiOwnerVerdict} reads: those already name every route a
 * browser with no account of its own may reach, which is this question. A second hand-written
 * census would be the one that drifts, and a route missing from it is a sign-in refused in
 * silence.
 */
function healablePath(path: string, ceremony: boolean): boolean {
  if (ceremony) return true;
  if (OWNER_FREE_EXACT.some((p) => path === p)) return true;
  return OWNER_FREE_PREFIXES.some((p) => path.startsWith(p));
}

/** Every code {@link ownerRefusal} can throw, for the surfaces that classify one. */
export function ownerRefusalCodes(): readonly string[] {
  return Object.values(OWNER_REFUSALS).map(([code]) => code);
}

/**
 * {@link attempt}, hearing an erased account. Who the request leaves under is read BEFORE it goes;
 * a `410 account_erased` then goes to the erased door with the account the server named. A 410
 * naming another account than the jar's is somebody else's answer. Never recoverable: no refresh.
 */
async function hearing<T>(
  path: string, opts: RequestOptions, seen: { account?: string | null }, ticket?: LaneTicket,
): Promise<T> {
  const before = erasedCapture();
  try {
    return await attempt<T>(path, opts, seen, ticket);
  } catch (err) {
    if (!(err instanceof ApiError) || err.status !== 410 || err.code !== ACCOUNT_ERASED) throw err;
    if (hearAccountErased(seen.account ?? null, before) === "not-ours") {
      reResolveApiOwner();
      throw responseNotOurs();
    }
    throw err;
  }
}

/** Consume progress through the same owner-checked transport as the purchase's final answer. */
async function readDraftStream(res: Response, preview: (text: string) => void): Promise<Response> {
  if (!res.body) throw offlineError();
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) throw offlineError();
      buffer += decoder.decode(value, { stream: true });
      let end: number;
      while ((end = buffer.indexOf("\n")) !== -1) {
        const frame = JSON.parse(buffer.slice(0, end)) as DraftStreamFrame;
        buffer = buffer.slice(end + 1);
        if (frame.type === "preview" && typeof frame.text === "string") {
          preview(frame.text);
        } else if (frame.type === "result") {
          const headers = new Headers();
          if (frame.retryAfter !== undefined) headers.set("Retry-After", frame.retryAfter);
          if (frame.syncSeq !== undefined) headers.set("X-Sync-Seq", frame.syncSeq);
          return new Response(JSON.stringify(frame.body), { status: frame.status, headers });
        }
      }
    }
  } finally {
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

async function attempt<T>(
  path: string,
  opts: RequestOptions = {},
  /** Set to the account the server named, or `null` when it named none. Left
      `undefined` when the request never reached a server. */
  seen?: { account?: string | null },
  /** Given back to the resume lane at the first answer, or the failure. */
  ticket?: LaneTicket,
): Promise<T> {
  if (!API_BASE) {
    throw new ApiError(0, "api_unconfigured", said("refusedUnconfigured", "This ohmail is not connected to a server."));
  }
  const read = privateRead(path, opts.method ?? "GET", "");
  if (read) {
    path = read.path;
    opts = { ...opts, method: "POST", body: read.body };
  }
  const method = opts.method ?? "GET";
  // Every ask declares it understands `410 account_erased` — see `shell/account-erased.ts` — and
  // names this build (`shell/client-declaration.ts`).
  const headers: Record<string, string> = { ...ERASED_DECLARATION, ...opts.headers, ...clientDeclaration() };
  const onDraftPreview = opts.onDraftPreview;
  const draftOwner = onDraftPreview ? boundApiOwner() : null;
  const draftFamily = draftOwner === null ? null : boundApiFamily(draftOwner);
  if (onDraftPreview) headers.Accept = "application/x-ndjson";
  const expected = opts.expectedOwner ?? opts.signingOutOf ?? draftOwner ?? undefined;
  const expectedFamily = opts.expectedFamily ?? draftFamily ?? undefined;
  if (expected !== undefined) headers[EXPECTED_ACCOUNT_HEADER] = expected;
  if (expectedFamily !== undefined) headers[EXPECTED_FAMILY_HEADER] = expectedFamily;
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  if (method !== "GET") {
    const csrf = csrfToken();
    if (csrf) headers["X-CSRF-Token"] = csrf;
  }

  // The door's request leaves now: a press that armed `pagehide` for it has nothing left to send.
  if (path === SIGN_OUT_PATH) disarmLogoutOnLeave();
  let res: Response;
  if (path === SUGGESTION_PATH && method === "POST" && opts.maySendSuggestion?.() === false) {
    throw new ApiError(0, "suggestion_consent_unavailable", "Suggestion consent is unavailable.", undefined, { coded: false });
  }
  try {
    const url = path === SIGN_OUT_PATH ? path : `${API_BASE}${path}`;
    const init: RequestInit = {
      method,
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      signal: opts.signal,
      cache: "no-store",
      // The sign-out's requests: the browser finishes them for a tab closed at the press.
      ...(path === "/reports/client" ? { redirect: "error" as const, referrerPolicy: "no-referrer" as const } : {}),
      keepalive: path === "/reports/client" || (path === SIGN_OUT_PATH && opts.headers?.[CLEAR_LOGOUT_HEADER] === undefined)
        || opts.signingOutOf !== undefined,
    };
    res = await sendRequest(url, init, () => fetch(url, init));
  } catch {
    ticket?.done(false);
    throw offlineError();
  }
  ticket?.done(true);

  // BEFORE the 204 shortcut: the sign-out door and the refresh's cookie branch both answer
  // empty, and an early return would skip the one thing this function is here to read.
  if (seen) seen.account = res.headers.get(OWNER_HEADER);
  // The same server answered: a "being updated" line has done its work.
  if (res.ok) noticeServerAnswered();

  if (onDraftPreview && res.headers.get("content-type") === "application/x-ndjson") {
    res = await readDraftStream(res, (text) => {
      if (draftOwner === null || boundApiOwner() !== draftOwner || !apiOwnerHolds(path) || !sessionFamilyHolds(draftFamily)) {
        throw ownerRefusal("mismatch");
      }
      if (res.headers.get(OWNER_HEADER) !== draftOwner) {
        reResolveApiOwner();
        throw responseNotOurs();
      }
      onDraftPreview(text);
    });
  }
  if (res.status === 204) return undefined as T;

  const text = await res.text().catch((err: unknown) => {
    // Headers alone cannot confirm erasure or tell us what happened to the subscription.
    if ((method === "DELETE" && path === "/account") || (method === "POST" && path === "/mailboxes")) {
      throw offlineError();
    }
    throw err;
  });
  let parsed: unknown = undefined;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = undefined;
    }
  }

  if (!res.ok) {
    const env = (parsed as {
      error?: { code?: string; message?: string; details?: unknown; retryable?: unknown };
    } | undefined)?.error;
    const retryAfterMs = retryAfterMsOf(res);
    if (res.status === ACCESS_REFUSED_STATUS && env?.code === ACCESS_REFUSED_CODE) {
      notifyAccessRefused(env.details);
    }
    // THIS APP IS TOO OLD FOR ITS SERVER, or the server is being updated (status and code together):
    // the one update line says so, and the error carries the same sentence for a surface that
    // renders `err.message`, saying nothing about the act.
    const updateAnswer = updateAnswerOf(res.status, env?.code);
    if (updateAnswer !== null) {
      noticeUpdateAnswer(updateAnswer, RELOAD_REMEDY);
      throw new ApiError(
        res.status,
        env!.code!,
        updateAnswerSentence(updateAnswer),
        env?.details,
        { coded: true, retryable: true, ...(retryAfterMs !== undefined ? { retryAfterMs } : {}) },
      );
    }
    throw new ApiError(
      res.status,
      env?.code ?? "internal",
      // The server's own sentence, except its unhandled fault: "internal error" is no sentence for a
      // person. Without one, the status is all that is known, and it is said.
      env?.message && env.code !== "internal" ? env.message : saidByStatus(res.status),
      env?.details,
      // `coded` is computed from the ENVELOPE, not from the fallback above — which is the
      // whole point: `code` is `"internal"` either way, and this is the field that says
      // whether a server of ours chose that word. See {@link ApiWire}.
      {
        coded: typeof env?.code === "string",
        ...(typeof env?.retryable === "boolean" ? { retryable: env.retryable } : {}),
        ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
      },
    );
  }
  return parsed as T;
}

/**
 * THE ACCESS REFUSAL, RAISED ONCE FOR THE WHOLE CLIENT: The server answers `402 subscription_required` at every door
 * an inactive account may not reach, so every one of this module's ~200 callers could meet it. Handling it at the
 * call sites would mean two hundred chances to render mail beside a refusal; the shell needs to know instead, once,
 * and swap the whole surface for the lock screen. A NOTIFIER and not a thrown state: the `ApiError` still propagates
 * unchanged, so nothing that already handles a refusal changes behaviour. This is a side channel the shell subscribes
 * to.
 */
export const ACCESS_REFUSED_STATUS = 402;
export const ACCESS_REFUSED_CODE = "subscription_required";

/**
 * WHERE THIS ACCOUNT STANDS WITH THE SERVICE — the entitlements program's own statement, never a
 * clock this client runs. Every field is a fact the server holds: a surface that worked out "two
 * days left" from the browser's clock would say a different thing on a machine whose clock is off,
 * and a sentence about somebody's account is the last place that may happen.
 */
export interface AccountLifecycle {
  state: "trialing" | "grace" | "past_due" | "active" | "closed" | "erased";
  /** Why it closed, or `null` — including for a closure the server could not attribute. */
  closedReason: null | "trial_ended" | "canceled" | "unpaid" | "suspended";
  /** While `grace` or `past_due`: when access stops. */
  graceUntil?: string | null;
  /** The trial’s end instant, when the billing program knows it. */
  trialEndsAt?: string | null;
  closedAt?: string | null;
  /** When the kept settings are erased; `null` while an operator holds the account. */
  erasureAt?: string | null;
  erasedAt?: string | null;
  formerlyPaid?: boolean;
}

/** The states this client knows. An unknown one is dropped — see {@link lifecycleOf}. */
const LIFECYCLE_STATES = [
  "trialing", "grace", "past_due", "active", "closed", "erased",
] as const;

/** The closure reasons this client has a sentence for. Anything else reads as "not attributed". */
const CLOSED_REASONS = ["trial_ended", "canceled", "unpaid", "suspended"] as const;

const isoOrNull = (v: unknown): string | null =>
  (typeof v === "string" && v.length > 0 ? v : null);

/**
 * Narrow a lifecycle block, or answer `undefined`.
 *
 * `undefined` is the OLD-SERVER answer and the unknown-state answer alike, and both must land in
 * the same place: the screens fall back to the undated sentences the lock has always shown. The
 * alternative — rendering a state this build does not know — is a screen that says nothing a
 * person can act on, which is worse than the honest older one.
 */
export function lifecycleOf(value: unknown): AccountLifecycle | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  const state = raw.state;
  if (typeof state !== "string") return undefined;
  if (!(LIFECYCLE_STATES as readonly string[]).includes(state)) return undefined;
  const reason = raw.closedReason;
  return {
    state: state as AccountLifecycle["state"],
    closedReason:
      typeof reason === "string" && (CLOSED_REASONS as readonly string[]).includes(reason)
        ? (reason as AccountLifecycle["closedReason"])
        : null,
    graceUntil: isoOrNull(raw.graceUntil),
    trialEndsAt: isoOrNull(raw.trialEndsAt),
    closedAt: isoOrNull(raw.closedAt),
    erasureAt: isoOrNull(raw.erasureAt),
    erasedAt: isoOrNull(raw.erasedAt),
    formerlyPaid: raw.formerlyPaid === true,
  };
}

/** Why access was refused, and where the customer can put it right. */
export interface AccessRefusedFacts {
  reason: "payment_required" | "suspended";
  manageUrl?: string;
  /**
   * WHAT HAPPENED AND WHEN. Absent from a server that predates the wall, and absent is not
   * "nothing happened": the screen then says the undated thing it has always said rather than
   * inventing a date for a person to plan around.
   */
  lifecycle?: AccountLifecycle;
  /** Where the settings document is served. Absent = no export door on this server, so none shown. */
  exportPath?: string;
}

type AccessRefusedSink = (facts: AccessRefusedFacts) => void;
let accessRefusedSink: AccessRefusedSink | null = null;


/**
 * Subscribe to access refusals. Returns the unsubscribe. LAST WRITER WINS — there is one shell
 * per document, and a second subscriber would mean two surfaces disagreeing about the same fact.
 */
export function onAccessRefused(sink: AccessRefusedSink): () => void {
  accessRefusedSink = sink;
  return () => { if (accessRefusedSink === sink) accessRefusedSink = null; };
}

/** Narrow the envelope's `details`. An unrecognised reason is `payment_required` — the arm whose
 *  remedy is a link the customer can act on, rather than one that reads as our fault. */
function notifyAccessRefused(details: unknown): void {
  // The drain loop reads the same decision (`shell/access-window.ts`).
  if (refusalIsStale(readOwner())) return;
  const owner = readOwner();
  storeVerdict(owner, "closed");
  const sink = accessRefusedSink;
  if (!sink) return;
  const d = (details ?? {}) as {
    reason?: unknown; manageUrl?: unknown; lifecycle?: unknown; exportPath?: unknown;
  };
  const reason = d.reason === "suspended" ? "suspended" : "payment_required";
  const url = typeof d.manageUrl === "string" && d.manageUrl.length > 0 ? d.manageUrl : undefined;
  const lifecycle = lifecycleOf(d.lifecycle);
  const exportPath =
    typeof d.exportPath === "string" && d.exportPath.startsWith("/") ? d.exportPath : undefined;
  // A sink that throws must not replace the refusal with its own failure.
  try {
    sink({
      reason,
      ...(url ? { manageUrl: url } : {}),
      ...(lifecycle ? { lifecycle } : {}),
      ...(exportPath ? { exportPath } : {}),
    });
  } catch { /* the ApiError below is the answer either way */ }
}

// ── The shapes this flow actually exchanges ──────────────────────────────────────────────

export interface PasskeyRow {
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
  twofaEnrolled: { webauthn: boolean; totp: boolean; recoveryCodes: boolean; recoveryCount?: number; recoveryGeneration?: string };
  /**
   * Has this address been proven? `withVerifiedEmail` refuses `POST /billing/checkout`
   * and `POST /mailboxes` while this is false, so `JoinScreen`'s `bootstrap()` reads it to
   * decide whether the `verify` step is still ahead — from SERVER state, like every other step.
   */
  emailVerified: boolean;
}

/** `POST /auth/register`, and `POST /auth/login` for a user with no factor yet (the re-entry path). */
export interface EnrollmentSession {
  familyId?: string;
  status: "enrollment";
  user: SessionUser;
  next: "enroll_2fa";
  enrollmentToken: string;
  expiresIn: number;
}

/**
 * `POST /auth/register` on the PUBLIC path (202). Deliberately carries nothing: no
 * session, no user, and no field that differs between a fresh address and one that already has
 * an account. The client shows "check your mail" and cannot say more than that, which is the
 * point rather than a limitation.
 */
export interface RegistrationPending {
  status: "ok";
}

/** `POST /auth/login` for a user who HAS a second factor. */
export interface TwofaChallenge {
  status: "twofa_required";
  accountId?: string;
  loginToken: string;
  methods: Array<"webauthn" | "totp" | "recovery_code">;
}

export type LoginResult = EnrollmentSession | TwofaChallenge;

/** A completed sign-in. The cookie client never sees `tokens` — they are stripped by design. */
export interface AuthenticatedSession {
  familyId?: string;
  status: "authenticated";
  user: SessionUser;
}

export interface MailboxDTO {
  id: string;
  provider: string;
  address: string;
  displayName: string | null;
  /** The person's own name, where this mailbox sends none and nobody was ever asked: a new letter may offer it once. */
  senderNameOffer?: string;
  /** When a person last decided this mailbox's sender name, none included. Absent: nobody did, or an older server. */
  senderNameDecidedAt?: string;
  status: string;
  /**
   * Last successful worker cycle, ISO-8601, or `null` for a mailbox that has never synced.
   *
   * The server has always sent this (the server's own mailbox DTO);
   * this client simply did not declare it, so the one fact that answers "is my mail actually
   * coming down?" was on the wire and unreachable. Settings → Mailboxes and the (i) panel
   * both read it. `null` is a real state and is rendered as one — a mailbox connected
   * seconds ago has not synced yet, and saying "never" is true while "just now" would not be.
   */
  lastSyncAt: string | null;
  inboxCheckedAt?: string | null;
  /**
   * HOW THIS MAILBOX SIGNS IN — `"password"` or `"oauth"` (cloud 0009). The server has always projected it
   * (`MailboxService.toDTO`); this client did not declare it, and without it the reconnect control for an oauth
   * mailbox is unrepresentable. That matters more than a missing field usually does: an oauth mailbox's only
   * credential is a refresh token, so the password/host form is meaningless for it, and offering "Edit" would let
   * somebody store a typed password beside an `authType: "oauth2"` credential that the dialler then refuses to use.
   * OPTIONAL, because a client build may be talking to an older API. Absent is read as `"password"` — the historical
   * behaviour, and the one that offers the form rather than withholding it.
   */
  authKind?: "password" | "oauth";
  /** Its servers reached without encryption, as the last proof found them. Absent: none, or an older server. */
  plaintextServers?: readonly ("imap" | "smtp")[];
  /**
   * WHO ORGANIZES THIS MAILBOX, AND WHETHER IT WAS EVER AGREED TO (mail 0083): `organizer` is this install; `reader`
   * is somebody else's, or nobody's. A reader is CONNECTED and its mirror is growing — what it does not do is move,
   * file or delete mail. The server has projected these since mail 0083 and this client did not declare them, which
   * is why the web pane's claim control was still gated on `status === "disabled"`: the one set the server refuses,
   * since a `disabled` row is a tombstone and a stood-down row is `connected`. OPTIONAL, and absent reads as
   * `organizer` at every site. Every install was one before the column existed, so a server that cannot say has not
   * demoted anybody; the dangerous default is the other one, which would put a claim banner over a mailbox this
   * install already organizes.
   */
  organizerRole?: "organizer" | "reader";
  /**
   * WHO holds it, when somebody else does — `null` when this install does, or when nobody ever
   * has. Those two cases are NOT distinguishable from this field, which is exactly why
   * {@link organizeConsentedAt} exists beside it.
   *
   * `since` is when that install BECAME the organizer, not when it was last seen: a banner says
   * "since Tuesday", never "last seen 40 seconds ago", because a heartbeat on a screen invites
   * somebody to sit and watch it.
   */
  organizedBy?: { kind: string | null; name: string | null; since: string | null } | null;
  /**
   * Whether that holder is still RENEWING (`held`) or stopped and left its claim behind
   * (`stopped`). `null` is "this install has not looked". The two want opposite sentences on
   * screen, which is why the lease's verdicts are not collapsed into a boolean anywhere they
   * reach a person.
   */
  organizerState?: "held" | "stopped" | null;
  /**
   * `false` while this door has not looked at who holds a reader row — its NULL `organizerState` is
   * then "not looked", not "nobody". Absent is a host older than the field, which reads as yes.
   */
  organizerChecked?: boolean;
  /** Is this address the account's own — the server's one set (not erased, not removed). Absent reads as yes. */
  addressIsOwn?: boolean;
  /**
   * Is the claim on this mailbox this install's own — the SERVER's comparison, not a client's.
   *
   * `organizedBy.kind` cannot answer it: `cloud` is what a second Cloud deployment is too, and
   * their ids differ by design. Optional because a host older than this field sends none, and
   * absent reads as NOT ours.
   */
  organizedByThisInstall?: boolean;
  /** Messages this mailbox set aside — the desktop's and phone's own sentence. Absent: an older server. */
  setAside?: number;
  /**
   * WHEN somebody agreed to let ohmail organize this mailbox, or `null` for "nobody has". ABSENT AND `null` ARE
   * DIFFERENT HERE, AND THE DIFFERENCE IS A CONTROL: The claim offer's server-side rule is `status <> 'disabled' AND
   * (organizer_role = 'reader' OR organize_consented_at IS NULL)`. Read `== null`, an ABSENT field — an API deployed
   * before mail 0083 — satisfies the second disjunct on every row, and the pane sprouts an "Organize here instead"
   * button on every mailbox of every older deployment, each of which would be refused. So every reader of this field
   * tests `=== null`, and the seam that maps it (`CloudShell`) forwards it UNTOUCHED rather than with a `?? null`.
   * This is the same absent-versus-null rule {@link initialImportCompletedAt} carries, with the sign chosen for the
   * same reason: collapse the unknown toward the state that offers LESS.
   */
  organizeConsentedAt?: string | null;
  /**
   * WHEN THE ORGANIZING SITUATION LAST CHANGED, AND WHEN IT WAS LAST ACKNOWLEDGED. The pair the once-only notice is
   * derived from — `organizerEventAt > organizerEventSeenAt`, with an unset `seenAt` meaning "never acknowledged".
   * Two instants and not a flag, so every door computes the same answer from the same facts and an acknowledgement
   * made on one of them reaches the others on their next poll. OPTIONAL, and absent withholds the line. A build that
   * cannot tell must not announce that a mailbox changed hands.
   */
  organizerEventAt?: string | null;
  organizerEventSeenAt?: string | null;
  /**
   * WHEN this install last gave this mailbox up deliberately, or `null`. Cleared by the next
   * claim, so it describes the current tenure rather than a history.
   *
   * It is the only thing separating a mailbox somebody released from one whose holder vanished:
   * both are readers with no holder, and only the first is something the person here did.
   */
  organizerReleasedAt?: string | null;
  /** When the closed account's park released it (mail 0135); the account reading open resumes it. */
  organizerParkedAt?: string | null;
  /** The standing "stop organizing here" ask, pending until the organizer's pass confirms it. */
  releaseRequestedAt?: string | null;
  /** Why that ask has not finished — `sibling_lapse` is a clone's live claim (mail 0121). */
  releaseRefusal?: "sibling_lapse" | null;
  /** The standing "organize here" press, spent by the gate's next pass. */
  takeoverAuthorizedAt?: string | null;
  /**
   * THE GAP OFFER (mail 0151): letters that arrived while no device organized this mailbox and that
   * the person's rules would file, counted once this install organizes it. Non-null only while the
   * offer waits for an answer (`POST /mailboxes/:id/gap-letters`). Undeclared here, it never reached
   * the shell, and the offer the server counted was drawn on no web surface.
   */
  gapLetters?: number | null;
  /** Mail 0158 — the same window's letters from senders the gate does not know; absent on an older server. */
  gapStrangers?: number | null;
  /**
   * WOULD A DECISION MADE HERE BE ACCEPTED BY WHOEVER ORGANIZES THIS MAILBOX?
   *
   * `true` only where a press has somewhere to go — the holder is still renewing and its build
   * can take a decision from a reader. OPTIONAL, and absent means the same as `false`: withhold
   * the controls and say why. The dangerous default is the other one, which draws a decision bar
   * whose every press ends in a refusal.
   */
  organizerAcceptsRequests?: boolean;
  /**
   * WHY a mailbox is in `error` (mail 0023). Null unless `status === "error"`.
   *
   * A stable KEY, not a sentence — the server never ships English, so the copy stays in
   * `messages/*.json` where it can be translated and edited without a deploy of the API.
   * `errorDetail` is an allowlisted token (an IMAP response code, a Node errno, an SQLSTATE)
   * and never an error message; it is diagnostic filler for a tooltip, not the label.
   */
  errorCode?: "auth" | "connect" | "tls" | "timeout" | "storage" | "sync" | "unknown" | null;
  errorDetail?: string | null;
  /** Beside `auth`/`timeout`: the server that refused or went quiet is on this computer (the desktop's door). */
  errorLocalServer?: boolean;
  /**
   * The Cloud-paired desktop's count of rows its copy could not store, beside `errorCode:
   * "storage"` — see `MailboxFacts.storeRefusals`. Absent means "not stated"; no server sends it.
   */
  storeRefusals?: { count: number; retrying: number; exact: boolean };
  failedAt?: string | null;
  retryCount?: number;
  /**
   * Why a `connected` mailbox is not being synced (mail 0029) — the second
   * time this exact gap has bitten: `lastSyncAt` was on the wire and
   * undeclared, and these two repeated it, because nothing makes a client
   * declare a field it is not yet reading. `syncBlockedReason` is a closed
   * set of three with a CHECK behind it, so unlike `errorCode` no value a
   * mail server chose can reach it. Typed `string` rather than the union:
   * the union's owner is `app/shell/mail-state.ts`, which the Desktop
   * mirror publishes and which may not import this file — one declaration, in the place that renders it.
   */
  syncBlockedReason?: string | null;
  syncBlockedSince?: string | null;
  /**
   * How many of the user's own filings this mailbox has not applied yet. The API never opens
   * IMAP — a decision writes `folder_state` and the worker moves on its next cycle — so between
   * press and cycle the mail is filed in ohmail and not on the server, and with the host
   * refusing connections the gap does not close while every other field says the mailbox is
   * fine. Optional, and the optionality is the contract: an older server omits it, and
   * `mail-state.ts` gates on `typeof === "number"` so absent says nothing rather than zero — a
   * `?? 0` anywhere between turns "we do not know" into "nothing is outstanding", wrong in
   * exactly the case the field exists for.
   */
  pendingMoves?: number;
  /**
   * Why those filings are outstanding — the same rows split by the operand
   * that decides (mail 0097). The count above was the only thing on the
   * wire, so one sentence covered every reason — including two where "the
   * server is catching up" is FALSE: a deferred row is not being caught up
   * with, and on a reader install the server is not the organizer.
   * Optional on {@link pendingMoves}' rule: absent is an older server, and
   * the client renders what it always rendered. `mail-state.ts` owns the
   * arm and the closed set; members are typed loosely here for `syncBlockedReason`'s reason.
   */
  filing?: {
    due: number;
    deferred: number;
    oldestPendingAt: string | null;
    nextAttemptAt: string | null;
    attempts: number;
    lastRefusalClass: string | null;
    /** The stuck rows alone — absent from an older server, whose client keeps the old count. */
    stuck?: number;
    stuckSince?: string | null;
    stuckRefusalClass?: string | null;
    asOf: string;
    lastCycleAt: string | null;
  };
  /**
   * Is new mail being fetched for this mailbox: `behind` when nothing is fetching or fetching has
   * fallen behind, `since` the last finished pass. `null` when this server does not say (a mailbox
   * it does not fetch, or a host that keeps no such record): silence, never "up to date".
   * Absent on a server older than the field.
   */
  fetching?: { behind: boolean; since: string | null } | null;
  /**
   * Why a `disabled` mailbox is disabled, when the LEASE decided it (mail
   * 0027) — the third time this gap has bitten and the most expensive: this
   * field did not exist on the server DTO either, so a stood-down mailbox
   * had `errorCode` null, `syncBlockedSince` null and nothing to say why —
   * observed live as a card calling a minutes-old mailbox "disconnected"
   * under a headline saying none was connected. `string` rather than the
   * union, exactly as `syncBlockedReason`: the set's client-side owner is
   * `mail-state.ts`, which the Desktop mirror publishes.
   */
  disabledReason?: string | null;
  /**
   * When this mailbox was connected.
   *
   * The ONE per-mailbox clock that is not shared. `lastSyncAt` is stamped for every mailbox a
   * worker cycle served in a single `UPDATE … WHERE id IN (…)`
   * (the sync worker), which is why two rows can report an identical
   * age to the second; `createdAt` is per row and immutable, so "connected 12 minutes ago and
   * nothing has arrived" is a sentence the client can actually stand behind.
   */
  createdAt?: string;
  /**
   * When this mailbox's FIRST import actually finished (mail 0038) — NULL
   * until a worker cycle completes with no backlog. The end-of-import
   * signal `lastSyncAt` cannot be: that column is shared across the pass
   * and lands after the first cycle whatever the backlog. This one is
   * per-mailbox and late, and `mail-state.ts` reads it as a FLOOR — a NULL
   * keeps the strip saying "still importing" even when this client's mirror
   * has stopped growing, which stops a partial mailbox reading as complete.
   * Optional so a stale bundle degrades to growth-only rather than crashing.
   */
  initialImportCompletedAt?: string | null;
  firstImportProgressUntil?: string;
  /**
   * The forwarding-detection notice's evidence pair (mail 0078). `inboundQuietSince` non-null is a
   * standing quiet episode: the worker judged this connected, healthy mailbox to have received
   * essentially no genuine inbound for a generous window — the shape a provider-level forward
   * without "keep a copy" leaves, once two days of debugging pointed at ohmail. The value is the
   * newest genuine inbound date; `inboundQuietDismissedAt` is the dismissal. The CLIENT owns the
   * comparison (`showInboundQuiet`): show iff `since` is set, health holds on screen, and
   * `dismissedAt` is null or predates `since` — a new episode's newer `since` re-shows. Optional:
   * an older API reads `undefined` and loses only the notice.
   */
  inboundQuietSince?: string | null;
  inboundQuietDismissedAt?: string | null;
  /**
   * The biggest message this mailbox's submission server said it will accept, in bytes (mail
   * 0055) — its own `SIZE` announcement, read from the EHLO the connect-time SMTP probe already
   * ran, or `null` when none. The compose surface used to state a CONSTANT ceiling — the hosted
   * API's request-body limit, a fact about one deployment and no mail server anywhere.
   * `composeAttachCap` takes the smaller of the two, so a provider capping submission below the
   * pipeline binds the form to the provider's number instead of a bounce after the wait.
   * Optional (an older API degrades to the constant); nullable ("announced nothing" is real and
   * resolves the same way).
   */
  smtpMaxSizeBytes?: number | null;
  /** Does ohmail read this mailbox's provider's word on a sender; absent where the server cannot say — see `MailboxFacts`. */
  providerConfirms?: boolean;
  /**
   * The provider's own Junk folder, canonical path, as discovery resolved it at the last attach
   * (mail 0065). ohmail never mirrors that folder, so the surfaces that explain where mail went
   * read this to NAME it — "Junk", "Spam", "Spamverdacht", whatever this server calls it.
   * Optional (an older API omits it) and nullable (no Junk folder, or nothing has attached yet);
   * every absence is the same instruction to the renderer: say nothing.
   */
  junkFolder?: string | null;
  /** The Sent folder the attach recorded (mail 0132), or `null`; absent on an older API — see `MailboxFacts`. */
  sentFolder?: string | null;
  /** Why sending is not set up for this mailbox, or `null` when it is — see `MailboxFacts`. */
  sendingUnsettledReason?: string | null;
  /**
   * How much mail is in this mailbox — present only on a response to
   * `?counts=1`. Optional for a DIFFERENT reason from every other field on
   * this type: not server age, but that THIS client decides per request
   * whether to ask — `mailboxes.list()` omits it, `list({ counts: true })`
   * gets it, both correct about the same mailbox at the same moment. Absent
   * means "nobody asked" and `0` means "empty" — two facts a renderer that
   * collapses them turns into "0 messages" about a full mailbox every time
   * a countless poll lands. `typeof === "number"`; never `?? 0`.
   */
  messageCount?: number;
  /**
   * An erasure of ohmail's copy still running (mail 0126), with the messages it has left —
   * absent on every other row. A finished erasure's row is not listed at all.
   */
  erasure?: { remaining: number };
  /**
   * How much mail the server says is in there — the first pull's denominator (mail 0083): Σ
   * `mailbox_folders.server_exists` over opened folders. Unlike {@link messageCount} it rides
   * EVERY response, including the 30 s poll — the server sums folder rows it was already
   * reading. Three reader rules: `typeof === "number"`, never `?? 0` (absent is "no folder
   * carries a count yet" or an older API; `0` claims the mail server holds nothing); it GROWS
   * as the first cycle walks the tree, a moving floor, so a derived remaining count can rise;
   * and it can be SMALLER than {@link messageCount}, so `remaining` clamps at zero and shows
   * nothing there.
   */
  serverMessageCount?: number;
  /**
   * WHERE A BUDGETED FIRST SYNC IS CONTINUING (mail 0115) — the folder the last pass's byte budget
   * stopped at. A first sync runs in bounded passes; the strip's count stepped and then sat still
   * with nothing saying why. Optional (an older API omits it) and nullable (no pass stopped);
   * every absence is the same instruction to the renderer: say nothing.
   */
  firstSyncStopFolder?: string | null;
}

/**
 * WHAT THE SERVER SAYS THIS ACCOUNT MAY DO — limits and stored bytes.
 *
 * Limits and AI metering belong to whoever operates the deployment: this client renders the
 * verdict it is handed and keeps no figures of its own. A self-hosted or desktop install has no
 * such program and is unmetered. The name is the older spelling of the same question.
 */
export interface SubscriptionStatus {
  /**
   * The account's counted stored mail-body bytes, rendered against
   * `entitlements.storageBytesLimit`. Optional: an absent value means "say nothing about
   * storage", never "0 of 0".
   */
  storageUsedBytes?: number;
  entitlements: {
    mailboxLimit: number;
    canAddMailbox: boolean;
    aiEnabled: boolean;
    syncEnabled: boolean;
    /** The effective stored-body cap in bytes. Optional: an older server omits it. */
    storageBytesLimit?: number;
    reason: string;
  };
}

// ── Auth ─────────────────────────────────────────────────────────────────────────────────

export const auth = {
  // `inviteCode` is OPTIONAL on the wire. A deployment with `TF_PUBLIC_SIGNUP=1`
  // accepts a body without it; one without still answers `validation_failed`, which is the
  // server's call and not this client's. Omitting the key is not the same as sending `""`
  // and the caller decides which it means.
  // TWO possible shapes, discriminated on `status`, because the two paths are different
  // in kind. The INVITE path returns an enrollment session (201) exactly as before. The PUBLIC
  // path returns `{status:"ok"}` (202) and NO session, byte-identically whether or not the
  // address already had an account — the continuation is the mail, which is the only place the
  // difference can be told to the one person entitled to know it.
  /** `locale` is the signup screen's language: the verification mail is written in it. */
  register: (b: { email: string; password: string; displayName: string; inviteCode?: string; locale?: "de" | "en" }) =>
    api<EnrollmentSession | RegistrationPending>("/auth/register", { method: "POST", body: b }),

  /**
   * `POST /auth/verify-email`. The password is REQUIRED alongside the token and is not a
   * convenience: a mailed link on its own would let whoever registered an address wait for its
   * real owner to click and thereby verify the REGISTRANT's account. See
   * `AuthService.verifyEmail` for the full chain.
   */
  verifyEmail: (b: { token: string; password: string }) =>
    api<EnrollmentSession | { status: "verified" | "already_verified" }>("/auth/verify-email", { method: "POST", body: b }),

  requestPasswordReset: (b: { email: string; locale: "de" | "en" }) =>
    api<{ status: "ok" }>("/auth/password/reset", { method: "POST", body: b }),

  checkPasswordReset: (token: string, signal: AbortSignal) =>
    api<{ status: "ok" }>("/auth/password/reset/complete", { method: "POST", body: { token, checkOnly: true }, signal }),
  completePasswordReset: (b: { token: string; password: string }) =>
    api<{ status: "ok" }>("/auth/password/reset/complete", { method: "POST", body: b }),

  /** Another link for the SESSION's own address. Takes no recipient, by design; the mail is in `locale`. */
  resendVerification: (locale?: "de" | "en") =>
    api<{ ok: true }>("/auth/verify-email/resend", { method: "POST", body: locale ? { locale } : {} }),
  /** Public signup resend. The server answers identically for every address and password pair. */
  resendPublicVerification: (b: { email: string; password: string; locale?: "de" | "en" }) =>
    api<{ ok: true }>("/auth/verify-email/resend-public", { method: "POST", body: b }),

  login: (b: { email: string; password: string }) =>
    api<LoginResult>("/auth/login", { method: "POST", body: b }),

  /**
   * `signal` is not decoration. `/login` runs a retry ladder beside a sign-in form, and a
   * confirm still in flight when a password is submitted can finish AFTER the new session's
   * cookies are set — and the refresh it may trigger rewrites the whole jar. Suppressing the
   * promise continuation does not undo that; only stopping the request does. Every other
   * caller omits it and is unchanged.
   */
  /**
   * `ceremony: true` is the FRONT DOOR's, and only the front door's — `resolveOwnerOutcome`, the
   * one classifier that establishes who this browser is. Every other caller of this method is an
   * ordinary shell read of the signed-in person's email, account id and enrolled factors, and is
   * owner-bound like the rest of the account surface. See {@link RequestOptions.ceremony}.
   */
  session: async (opts: { signal?: AbortSignal; ceremony?: boolean; expectedOwner?: string | null; noRefresh?: true } = {}) => {
    const answer = await api<{ user: SessionUser; scope: "full" | "enrollment"; familyId?: string; reuseSweeps?: ReuseSweep[] }>(
      "/auth/session", opts,
    );
    publishReuseSweeps(answer);
    return answer;
  },

  /** OK on the reuse sweeps the session read listed; the feed drops them on the 204, a refusal rejects. */
  acknowledgeReuseSweeps: async (ids: readonly string[]): Promise<void> => {
    await api<void>(REUSE_SWEEPS_ACK_PATH, { method: "POST", body: { ids } });
    dropReuseSweeps(ids);
  },

  /**
   * The sign-out door: it revokes the family this jar's refresh cookie names, which survives a
   * renewal in another tab whose answer never arrived. No body, the refresh request's own shape.
   * `mayProceed` is asked inside the cookie lock before the request leaves (see `RequestOptions`).
   */
  logout: async (opts: { mayProceed?: () => boolean; expectedFamily?: string; expectedAccount?: string } = {}): Promise<void> => {
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), SIGN_OUT_DEADLINE_MS);
    try {
      const { expectedAccount, ...guard } = opts;
      return await api<void>(SIGN_OUT_PATH, {
        method: "POST", signal: deadline.signal, ...guard,
        ...(expectedAccount === undefined ? {} : { headers: { [EXPECTED_ACCOUNT_HEADER]: expectedAccount } }),
      });
    } finally {
      clearTimeout(timer);
    }
  },

  /** Called while sign-out holds the cross-tab cookie lock. */
  clearLogoutCookies: (expectedFamily: string) => attempt<void>(SIGN_OUT_PATH, {
    method: "POST", expectedFamily, headers: { [CLEAR_LOGOUT_HEADER]: "1" },
    signal: AbortSignal.timeout(SIGN_OUT_DEADLINE_MS),
  }),

  /**
   * A Sign out press's door request leaves after the wake revoke and the cookie lock, and no page load
   * follows a tab closed before that: such a page sends it from `pagehide` (outside the lock, kept alive,
   * unread). The press's only: the finisher's door waits for `mayProceed`.
   */
  armLogoutOnLeave: (expectedFamily?: string, mayProceed?: () => boolean, expectedAccount?: string): void => {
    disarmLogoutOnLeave();
    logoutOnLeave = () => {
      if (mayProceed?.() === false || (expectedFamily !== undefined && !sessionFamilyHolds(expectedFamily))) return;
      void attempt<void>(SIGN_OUT_PATH, {
        method: "POST", expectedFamily,
        ...(expectedAccount === undefined ? {} : { headers: { [EXPECTED_ACCOUNT_HEADER]: expectedAccount } }),
      }).catch(() => undefined);
    };
    globalThis.window?.addEventListener("pagehide", logoutOnLeave);
  },

  // ── 2FA enrollment (the enrollment-session surface: the server's `enrollmentOk` routes) ──

  webauthnRegisterOptions: (enrollment?: EnrollmentExpectation | { expectedOwner?: string | null }) =>
    api<{ options: PublicKeyCredentialCreationOptionsJSON }>("/auth/2fa/webauthn/register/options", {
      ...enrollment, method: "POST", body: {},
    }),

  /**
   * `session` is present ONLY when this was the FIRST factor: enrolling it EXCHANGES the
   * enrollment session for a full one, which is what makes the passkey step the
   * moment onboarding stops being password-only.
   */
  webauthnRegisterVerify: (
    b: { credential: unknown; label: string },
    enrollment?: EnrollmentExpectation | { expectedOwner?: string | null },
  ) =>
    api<{ credentialId: string; twofaEnrolled: SessionUser["twofaEnrolled"]; session?: AuthenticatedSession }>(
      "/auth/2fa/webauthn/register/verify", { ...enrollment, method: "POST", body: b },
    ),

  totpEnroll: (expectedOwner?: string | null, enrollment?: EnrollmentExpectation) => api<{ secret: string; otpauthUrl: string }>("/auth/2fa/totp/enroll", {
    expectedOwner, ...enrollment, method: "POST", body: {},
  }),

  totpActivate: (b: { code: string }, expectedOwner?: string | null, enrollment?: EnrollmentExpectation) =>
    api<{ twofaEnrolled: SessionUser["twofaEnrolled"]; session?: AuthenticatedSession }>(
      "/auth/2fa/totp/activate", { expectedOwner, ...enrollment, method: "POST", body: b },
    ),

  /**
   * Recovery codes. Double-gated on purpose: `enrollmentOk` AND `stepUp`, and the
   * two are independent — which is what makes "passkey first, then codes" a structural
   * order rather than client discipline. Calling this before a factor lands 403s.
   */
  recoveryCodes: (expectedOwner?: string | null) => api<{ codes: string[]; generation?: string }>("/auth/2fa/recovery-codes", { expectedOwner, method: "POST", body: {} }),

  recoveryCodesIfMissing: async (account: string, family?: string) => {
    const owner = readOwnerMarker();
    const cookieFamily = readSessionFamily();
    const captured = binding;
    const legacyMark = cookieFamily === null ? jarMark() : null;
    const mayProceed = () => {
      const current = readOwnerMarker();
      if (binding !== captured || current.kind !== owner.kind || current.kind === "signed-out") return false;
      return (current.kind !== "account" || current.id === account)
        && readSessionFamily() === cookieFamily
        && (cookieFamily === null || family === undefined || cookieFamily === family)
        && (legacyMark === null || jarMark() === legacyMark);
    };
    try {
      const answer = await api<{ codes: string[] }>("/auth/2fa/recovery-codes", {
        method: "POST",
        body: {},
        noRefresh: true,
        mayProceed,
        ...(boundApiOwner() === account ? { expectedOwner: account } : {}),
        headers: {
          "X-Ohmail-Recovery-If-Missing": "1",
          [EXPECTED_ACCOUNT_HEADER]: account,
          ...(family === undefined ? {} : { [EXPECTED_FAMILY_HEADER]: family }),
        },
      });
      if (!mayProceed()) throw ownerRefusal("mismatch");
      return answer;
    } catch (err) {
      if (!mayProceed()) throw ownerRefusal("mismatch");
      if (codeOf(err) === "recovery_codes_exist") return null;
      throw err;
    }
  },

  /**
   * Remove the authenticator. `DELETE /auth/2fa/totp` shipped with the rest of the 2FA surface and had NO
   * client until Settings → Security existed to call it, which is a large part of why 2FA read
   * as one-way: enrol once during signup, then no route back.
   *
   * Step-up gated at the route AND re-checked in `AuthService.requireStepUp` — deliberately
   * double-gated, because it is the one destructive call in this group. The server also refuses
   * to remove the last surviving factor, so the UI's decision to hide the button unless a
   * passkey remains is a courtesy, not the enforcement.
   */
  totpRemove: (expectedOwner?: string | null) => api<void>("/auth/2fa/totp", { expectedOwner, method: "DELETE" }),

  /** The person's passkeys. A server from before it listed them answers 404. */
  passkeys: (expectedOwner?: string | null) => api<{ items: PasskeyRow[] }>("/auth/passkeys", { expectedOwner }),
  passkeyRename: (id: string, label: string, expectedOwner?: string | null) =>
    api<void>(`/auth/passkeys/${encodeURIComponent(id)}`, { expectedOwner, method: "PATCH", body: { label } }),
  /** Asks for a fresh factor and refuses the last one, as {@link totpRemove}. */
  passkeyRemove: (id: string, expectedOwner?: string | null) =>
    api<void>(`/auth/passkeys/${encodeURIComponent(id)}`, { expectedOwner, method: "DELETE" }),

  /**
   * Change the password. Step-up gated at the route and in the service; a wrong current password
   * is 401 `credential_refused`, a verdict this client never renews and sends again. `revoked` is
   * how many other sessions were signed out; this one stays.
   */
  changePassword: (b: { currentPassword: string; newPassword: string }) =>
    api<{ revoked: number }>("/auth/password", { method: "POST", body: b }),

  // ── Sign-in completion ────────────────────────────────────────────────────────────────

  webauthnAssertOptions: (b: { loginToken: string }) =>
    api<{ options: PublicKeyCredentialRequestOptionsJSON }>("/auth/2fa/webauthn/assert/options", {
      method: "POST", body: b,
    }),

  webauthnAssertVerify: (b: { loginToken: string; credential: unknown }) =>
    api<AuthenticatedSession>("/auth/2fa/webauthn/assert/verify", { method: "POST", body: b }),

  totpVerify: (b: { loginToken: string; code: string }) =>
    api<AuthenticatedSession>("/auth/2fa/totp/verify", { method: "POST", body: b }),

  /**
   * Mint the one-use code the desktop app exchanges for a session of its own (`/link-desktop`).
   * Step-up gated at the route; this client only lets the refusal through — swallowing `403
   * step_up_required` would turn "your step-up expired" into "linking does not work". `expiresIn`
   * is SECONDS and the page counts down with it (the TTL is the server's `desktopLinkTtlMs`; a
   * copy here would drift silently). `challenge` is the public half of a PKCE pair the desktop
   * invented before opening this page; sending it binds the code to whoever holds the verifier,
   * which is what makes handing the code back over a URL scheme safe. Omitting it is the browser
   * flow, where the code is meant to be retyped.
   */
  desktopLink: (b: { challenge?: string } = {}) =>
    api<{ code: string; expiresIn: number }>("/auth/desktop-link", {
      method: "POST",
      body: b.challenge ? { challenge: b.challenge } : {},
    }),

  recoveryVerify: (b: { loginToken: string; code: string }) =>
    api<AuthenticatedSession & { remainingCodes: number }>("/auth/2fa/recovery-codes/verify", {
      method: "POST", body: b,
    }),

  // ── Step-up re-verification (the inline ceremony behind a stale 5-minute window) ────────
  //
  // `step_up_required` used to be a dead end: the only remedy a pane could offer was a full
  // sign-out/sign-in round trip. These three re-run the sign-in second factor against the
  // SESSION THE BROWSER ALREADY HOLDS and re-stamp its factor clock — the response is
  // `{ok: true}` and carries NO cookies and NO tokens (the server censuses that), so nothing
  // about the session changes except that step-up-gated verbs work again for five minutes.
  // A pane catches `step_up_required`, runs one of these, and retries its own verb.

  stepUpTotp: (b: { code: string }, expectedOwner?: string | null) =>
    api<{ ok: true }>("/auth/step-up/totp", { expectedOwner, method: "POST", body: b }),

  stepUpWebauthnOptions: (expectedOwner?: string | null) =>
    api<{ options: PublicKeyCredentialRequestOptionsJSON }>("/auth/step-up/webauthn/options", {
      expectedOwner, method: "POST", body: {},
    }),

  stepUpWebauthnVerify: (b: { credential: unknown }, expectedOwner?: string | null) =>
    api<{ ok: true }>("/auth/step-up/webauthn/verify", { expectedOwner, method: "POST", body: b }),

  /** One recovery code, spent: for somebody whose authenticator is gone. */
  stepUpRecoveryCode: (b: { code: string }, expectedOwner?: string | null) =>
    api<{ ok: true; remainingCodes: number }>("/auth/step-up/recovery-code", { expectedOwner, method: "POST", body: b }),

  /**
   * The native authorize ceremony, both halves. The read describes what is about to be
   * authorized and spends nothing; the confirm is the press that mints the code and hands back
   * where to send the browser next. `ceremony: true` for the same reason the desktop link sets
   * it — this is a credential ceremony, not an ordinary read of somebody's mail.
   */
  authorizeRequest: (handle: string, opts: { signal?: AbortSignal } = {}) =>
    api<AuthorizeRequestDTO>(`/oauth/authorize/request?request=${encodeURIComponent(handle)}`, {
      ...opts, ceremony: true,
    }),

  confirmAuthorize: (handle: string) =>
    api<{ redirect: string }>("/oauth/authorize", {
      method: "POST", body: { request: handle }, ceremony: true,
    }),

  /**
   * The one-confirm desktop sign-in, the browser's three calls. The read describes the request
   * and spends nothing; the confirm is step-up gated at the route (a 403 `step_up_required` is
   * the page's cue to ask for the factor inline); "Not me" ends the request. No `ceremony` flag:
   * these act AS the signed-in account, so the account boundary applies to them.
   */
  desktopApproval: (id: string, opts: { signal?: AbortSignal } = {}) =>
    api<DesktopApprovalDTO>(`/auth/desktop-approval/${encodeURIComponent(id)}`, opts),

  recoverDesktopApproval: (id: string, signal: AbortSignal) =>
    api<DesktopApprovalDTO>(`/auth/desktop-approval/${encodeURIComponent(id)}?recover=1`, { signal }),

  confirmDesktopApproval: (id: string, code?: string, requestBrowserCode = false, totpProof?: string, signal?: AbortSignal) =>
    api<{ approved: true; browserCode?: string }>(`/auth/desktop-approval/${encodeURIComponent(id)}/confirm`, {
      method: "POST", signal,
      body: totpProof ? { totpCode: code, totpProof }
        : requestBrowserCode ? { requestBrowserCode, bindingCode: code } : { deviceCode: code },
    }),

  denyDesktopApproval: (id: string) =>
    api<{ denied: true }>(`/auth/desktop-approval/${encodeURIComponent(id)}/deny`, {
      method: "POST", body: {},
    }),
};

/** What the approval page shows. `ipClass` is a network class, never an address. */
export interface DesktopApprovalDTO {
  scope?: "calendar";
  proofReturn?: string;
  stepUpRequired?: boolean;
  totpProof?: string;
  legacyApproval?: boolean;
  browserCodeAvailable?: boolean;
  bindingRequired?: boolean;
  confirmedElsewhere?: boolean;
  browserCodePending?: boolean;
  browserCode?: string;
  codeRequired?: boolean;
  label: string;
  platform: string;
  requestedAt: string;
  ipClass: string;
  /** The server's comparison of the computer's network with this browser's; an older server sends none. */
  network?: "same" | "different" | "unknown";
  expiresIn: number;
  approved: boolean;
}

/** What the confirmation page shows. The address arrives MASKED — the server does the masking. */
export interface AuthorizeRequestDTO {
  clientId: string;
  redirectUri: string;
  scope: string;
  address: string;
  expiresIn: number;
}

// ── Pairing tokens (wherever `/hello` announces `features.pairing` — the self-host server
//    mints BOTH grants; the managed service mints device-pair only, its invite arms refused
//    server-side because that deployment wires no invite bridge) ─────────────────────────────

/**
 * One row of `GET /pair` — the caller's own mints, never the token itself (raw tokens exist
 * exactly once, in the mint response; only their hash is at rest). `status` is the server's
 * derivation, consumed > revoked > expired > live.
 */
export interface PairingTokenDTO {
  id: string;
  grant: "invite" | "device-pair";
  label: string;
  createdAt: string;
  expiresAt: string;
  consumedAt: string | null;
  revokedAt: string | null;
  status: "live" | "consumed" | "revoked" | "expired";
}

export const pair = {
  /**
   * `POST /pair` with the `invite` grant — the invite mint. Step-up gated (handing out a
   * credential that opens the server is a ceremony), and the answer's `token` is the raw
   * token's ONE appearance: the list below never carries it and nothing stores it. No
   * `ttlSeconds` is sent, so the server's own invite default (seven days) applies — the pane's
   * copy states that lifetime, and deriving both from one place is what keeps the sentence true.
   */
  mint: (b: { label?: string }, expectedOwner?: string | null) =>
    api<{ id: string; token: string; grant: "invite"; label: string; expiresAt: string }>(
      "/pair", { expectedOwner, method: "POST", body: { grant: "invite", ...(b.label ? { label: b.label } : {}) } },
    ),

  /**
   * `POST /pair` with the `device-pair` grant — the device mint behind Settings → Devices'
   * "Add a device". Step-up gated exactly as the invite mint is, and the returned `token` is
   * likewise the raw value's ONE appearance: the pane turns it into the frozen
   * `${apiOrigin}/pair#<token>` link (QR + typed entry) and never stores it. No `ttlSeconds`
   * is sent, so the server's device-pair default (five minutes) applies — the pane's copy
   * states that lifetime, and deriving both from one place keeps the sentence true.
   */
  mintDevice: (b: { label?: string }, expectedOwner?: string | null) =>
    api<{ id: string; token: string; grant: "device-pair"; label: string; expiresAt: string }>(
      "/pair", { expectedOwner, method: "POST", body: { grant: "device-pair", ...(b.label ? { label: b.label } : {}) } },
    ),

  /** The caller's own pairing tokens, newest first — metadata only, see {@link PairingTokenDTO}. */
  list: (expectedOwner?: string | null) => api<{ items: PairingTokenDTO[] }>("/pair", { expectedOwner }),

  /**
   * Take back one live token. Step-up gated like the mint — but 404 for every miss (spent,
   * expired, someone else's), which the pane treats as "already gone" rather than an error:
   * the row it names is leaving the list either way.
   */
  revoke: (id: string, expectedOwner?: string | null) => api<void>(`/pair/${encodeURIComponent(id)}`, { expectedOwner, method: "DELETE" }),

  async checkInvite(token: string, signal: AbortSignal): Promise<boolean> {
    if (token.length > 512) return false;
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
    const tokenHash = btoa(String.fromCharCode(...new Uint8Array(digest)))
      .replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
    const { state } = await api<{ state: string }>("/pair/state", {
      method: "POST", body: { grant: "invite", tokenHash }, signal,
    });
    return state === "live";
  },
  /**
   * `POST /pair/redeem` with the `invite` grant: a pairing token in, an email-bound invite code out — the client's
   * next move is `auth.register` with that code, which is the existing invite path unchanged. Anonymous by design
   * (the redeemer has no session yet; the token IS the credential), so there is no cookie and no CSRF pair on this
   * call — `api()` sends the CSRF header only when the cookie exists, which it does not at first-run. The one caller
   * today is the self-host FIRST-RUN page, redeeming the setup token the server printed at boot. Whether the
   * resulting account starts email-verified is decided by the SERVER from the consumed token's own record (ownerless
   * first-boot token: yes), never by anything sent here — see `redeemInviteGrant` in packages/services.
   */
  redeemInvite: (b: { token: string; email: string }) =>
    api<{ grant: "invite"; invite: { code: string; email: string; expiresAt: string } }>(
      "/pair/redeem", { method: "POST", body: { grant: "invite", token: b.token, email: b.email } },
    ),
};

// ── Devices — the sessions signed into this account, and the take-back ────────────────────

/**
 * One row of `GET /devices` — a live session. `id` is the DEVICE id for a NAMED device and the session's own id for a
 * plain browser sign-in (both are what `DELETE /devices/:id` takes); `label` is the pairing mint's own word for the
 * device ("kitchen iPad") and empty for a plain sign-in. `current` marks the session making the request, which is the
 * one row the pane must not offer to revoke — that verb already exists and is called signing out. `named` is the
 * server's own discriminator (does a device row back this session?): `false` is a plain browser sign-in, which the
 * pane may collapse into one group; `true` is a paired device or the desktop app, listed individually. OPTIONAL
 * because an older server does not send it — absent means "treat as named", i.e. the pre-grouping rendering, which
 * degrades to exactly what that server's list looked like.
 */
export interface DeviceDTO {
  id: string;
  /**
   * The server's device vocabulary. `"macos"` is the legacy spelling for a native desktop of
   * unrecorded platform; current installs declare the platform-qualified kinds. Typed with a
   * trailing open arm so a NEWER server's kind renders as the generic fallback instead of
   * failing to parse — the same forward tolerance `named` has in the other direction.
   */
  kind:
    | "web" | "macos"
    | "desktop-linux" | "desktop-macos" | "desktop-windows"
    | "mobile-android" | "mobile-ios"
    | (string & {});
  label: string;
  createdAt: string;
  lastSeenAt: string;
  ip: string;
  current: boolean;
  named?: boolean;
  pushToken: string | null;
}

export const devices = {
  /** The caller's own live sessions, newest first. */
  list: (expectedOwner?: string | null) => api<{ items: DeviceDTO[] }>("/devices", { expectedOwner }),

  /**
   * Revoke a device's sessions — the take-back that makes offering a pairing QR safe at all.
   * Step-up gated (`DELETE /devices/:id`); the pane answers a 403 `step_up_required` with the
   * inline re-verification prompt rather than a dead end.
   */
  revoke: (id: string, expectedOwner?: string | null) => api<void>(`/devices/${encodeURIComponent(id)}`, { expectedOwner, method: "DELETE" }),

  /**
   * Sign out every OTHER plain web session in one act — the collapsed group's verb. The
   * server scopes it structurally (device-less, full-scope, never the caller's session or
   * family, never a paired device) and answers how many it revoked. Step-up gated like every
   * other credential revocation.
   */
  revokeWebSessions: (expectedOwner?: string | null) =>
    api<{ revoked: number }>("/devices/revoke-web-sessions", { expectedOwner, method: "POST", body: {} }),
};

// ── Mailboxes ────────────────────────────────────────────────────────────────────────────

export interface CreateMailboxBody {
  provider: string;
  address: string;
  /** The name letters carry; `null`: none, as the form showed it. Left out, the server decides. */
  displayName?: string | null;
  /**
   * `port`/`secure` OMITTED asks the server's probe to auto-detect: 993 implicit TLS first,
   * then 143 STARTTLS, storing whichever it proved. Presets keep sending their known pair.
   * `allowInsecure` is the explicit plaintext consent for a server the probe reported as
   * having no TLS at all — sent only after the user checked the opt-in, and re-verified
   * server-side before it is honored. The `smtp` block carries its OWN consent, for its own server.
   */
  imap: { host: string; port?: number; secure?: boolean; user: string; pass: string; allowInsecure?: boolean };
  smtp?: { host: string; port?: number; secure?: boolean; user?: string; pass?: string; allowInsecure?: boolean };
}

/**
 * A PATCH of an existing mailbox. Partial by design — the server MERGES a transport block over the stored connection
 * params, so `{ imap: { pass } }` rotates only the password and keeps the host/port/user that are already stored.
 * `pass` is required whenever an `imap` block is present: it is the presence of a secret that makes the server re-try
 * the login before storing anything. A block with a corrected host and no password would rewrite nothing and prove
 * nothing, so the type forbids it — to change a host you re-enter the password, which is the credential that gets
 * tried and re-encrypted. The connection params (host/port/user) are never echoed by `GET /mailboxes`, so a form
 * cannot pre-fill them; an omitted field means "keep what is stored", not "clear it".
 */
export interface UpdateMailboxBody {
  displayName?: string | null;
  status?: "connected" | "disabled";
  /** `allowInsecure` as on {@link CreateMailboxBody.imap} — consent, re-verified server-side. */
  imap?: { host?: string; port?: number; secure?: boolean; user?: string; pass: string; allowInsecure?: boolean };
  smtp?: { host?: string; port?: number; secure?: boolean; user?: string; pass: string; allowInsecure?: boolean };
}

export const mailboxes = {
  /**
   * The account's mailboxes. `counts` asks the server to add `MailboxDTO.messageCount` to every row — one grouped
   * aggregate over the account's mail. It is OFF by default and every polled caller leaves it off:
   * `MailStateProvider` reads this route every 30 s in every open tab for the status strip, and the Settings pane
   * reads it every 10 s while it is on screen. Ask for the count when a screen that shows it opens, not on a
   * heartbeat. An older server ignores the parameter and answers the bare list, which is why the field is optional on
   * the DTO and why a renderer must read it with a `typeof === "number"` guard rather than treating an absent field
   * as zero.
   */
  list: (opts: MailboxListOptions & { poll?: boolean } = {}, expectedOwner?: string) =>
    api<{ items: (MailboxDTO & FirstReadProjection)[]; service?: { state: "ok" | "updating" | "catching_up" | "delayed"; since: string | null; until: string | null } | null }>(mailboxListPath(opts), {
      expectedOwner,
      ...(opts.poll && binding.kind === "bound" ? { headers: { "X-Ohmail-Roster-Poll": "1" } } : {}),
    }),
  /**
   * Queue a mailbox sync. The organizer can rescan its folders. A read-only mailbox
   * can request an ordinary check.
   */
  resync: (id: string) =>
    api<{ status: string; readOnlyCheck?: true; requestedAt?: string }>(`/mailboxes/${id}/resync`, { method: "POST", body: {} }),
  /**
   * Dismiss the forwarding-detection notice for this mailbox (mail 0078). Stamps
   * `inboundQuietDismissedAt` and answers the fresh DTO so the pane settles at once; the notice
   * returns only when a NEW quiet episode postdates the stamp. Idempotent — a repeat press
   * re-stamps the same dismissal.
   */
  dismissInboundQuiet: (id: string) =>
    api<MailboxDTO>(`/mailboxes/${id}/inbound-quiet/dismiss`, { method: "POST", body: {} }),
  /** The answer to a new letter's one question, "Send as …?": yes writes the person's own name, no writes none. */
  answerSenderName: (id: string, use: boolean) =>
    api<MailboxDTO>(`/mailboxes/${id}/sender-name`, { method: "POST", body: { use } }),
  /**
   * `POST /mailboxes` is `stepUp`-gated — it writes envelope-encrypted credentials. During
   * onboarding the passkey/TOTP enrollment that just happened IS the fresh second factor, so
   * the step-up window is open; a user who wanders off and comes back gets `step_up_required`
   * and has to re-authenticate, which is the correct outcome and not an error to paper over.
   */
  create: (b: CreateMailboxBody, opts?: { expectedOwner?: string; signal: AbortSignal; idempotencyKey: string }) =>
    api<MailboxDTO>("/mailboxes", {
      expectedOwner: opts?.expectedOwner, signal: opts?.signal, method: "POST", body: b,
      ...(opts ? { headers: { "Idempotency-Key": opts.idempotencyKey } } : {}),
    }),

  /**
   * `POST /mailboxes/discover`: which provider hosts a domain's mail. The body is `{ domain }` and nothing else
   * (`discoveryRequestFor`); the answer only pre-fills a form, read through `readDiscovery`.
   */
  discover: (b: { domain: string }, signal?: AbortSignal) =>
    api<unknown>("/mailboxes/discover", { method: "POST", body: b, ...(signal ? { signal } : {}) }),

  /**
   * Test a connection without creating anything — `POST /mailboxes/probe`. `connection`-classed and `stepUp`-gated
   * with {@link create}, because the body carries a mailbox password; no `:id` because no row exists yet, and it
   * writes nothing at all. The failure shape is `create`'s by construction: the server throws the same
   * `mailbox_probe_failed` refusal with the same seven-member `details.reason` taxonomy, so `probeReasonOf`
   * classifies both and every connect-failure surface renders a test failure with no new copy. Only SUCCESS is new,
   * and it carries a folder count — the checkable part: a greeting and an accepted LOGIN prove host, port, TLS and
   * password but not that the account can READ anything. The LIST runs inside the connection that proved the password
   * (a second dial would be a second login, charged again by providers that rate-limit auth).
   */

  /**
   * `folders` is `null` where no count was taken; a renderer shows a verdict with no number rather than "0 folders".
   * `smtp` asks about the outgoing server as well (its password is the incoming one), and only then is
   * `sending` answered; a blank host is `not_configured`.
   */
  probe: (b: {
    address: string;
    imap: { host: string; port?: number; secure?: boolean; user?: string; pass: string; allowInsecure?: boolean };
    smtp?: { host: string; port?: number; secure?: boolean; user?: string; allowInsecure?: boolean };
  }) =>
    api<{ ok: true; host: string; user: string; folders: number | null; sending?: ProbeSending }>(
      "/mailboxes/probe", { method: "POST", body: b },
    ),

  /**
   * Change a connected mailbox's settings — the reconnect/rotate path.
   *
   * `stepUp`-gated exactly like `create`, because it writes an envelope-encrypted credential, and
   * for the same reason it tries the login before it stores it: a rotated password the mail server
   * refuses is answered `mailbox_probe_failed` and the OLD credential is left in place, so a typo
   * here cannot take a working mailbox offline. The caller shows the `details.reason` sentence and
   * lets the user correct the field they just typed — nothing is stood down.
   */
  update: (id: string, b: UpdateMailboxBody) =>
    api<MailboxDTO>(`/mailboxes/${id}`, { method: "PATCH", body: b }),

  /**
   * REMOVE A MAILBOX — stop organizing it, and forget the login stored for it. `stepUp`-gated with `create` and
   * `update`, and for the mirror image of their reason: those two STORE a mailbox password, this one DESTROYS the
   * stored credential and ends the mail flowing into an account. The route has existed since the mailbox surface was
   * built and until now nothing in any client called it — the only way to disconnect a mailbox was to ask somebody
   * with database access. 204, and it is a SOFT delete on the server: the row stays because `messages.mailbox_id`
   * references it, the credential rows go, the lease columns are cleared, and the pending scheduled sends are closed
   * with a sentence. Nothing reaches the IMAP mailbox — no folder is touched and no message is deleted there — which
   * is the load-bearing claim the confirmation makes and the reason it can be made at all.
   */
  remove: (id: string) => api<void>(`/mailboxes/${id}`, { method: "DELETE" }),

  /**
   * REMOVE A MAILBOX AND ERASE OHMAIL'S COPY OF ITS MAIL — the same step-up gated route with
   * `?erase=1`. `confirm` is the address the person TYPED, never one this client fills in: the
   * server compares it to the row it is about to erase and refuses `erase_not_confirmed`
   * otherwise. It travels in the BODY, so the address is not in the URL. Answers the receipt.
   * Nothing on the mail server is touched.
   */
  erase: (id: string, confirm: string) =>
    api<MailboxErasure>(`/mailboxes/${id}?erase=1`, { method: "DELETE", body: { confirm } }),

  /**
   * WHO IS ORGANIZING THIS MAILBOX RIGHT NOW, read from the mailbox itself. Exactly one ohmail organizes a mailbox at
   * a time, and the claim lives in an unsubscribed `ohmail/_meta` folder because that is the only thing a desktop
   * install and Cloud both see. When Cloud loses a mailbox it records why and stops — and from then on nothing
   * re-reads the claim, so the stored reason is a snapshot of the moment it stood down and not an answer to "is that
   * install still running?". This asks the mailbox. A short-lived IMAP connection, so it is not free and is not
   * polled. It is read once, when somebody is about to decide something.
   */
  organizer: (id: string) => api<OrganizerPeek>(`/mailboxes/${id}/organizer`),

  /**
   * CHECK THIS MAILBOX: the server's folder counts against this account's copy, one STATUS per
   * folder under one bounded budget. Read-only on both sides; the pane narrows the answer, so it is
   * typed `unknown` here.
   */
  selfCheck: (id: string) => api<unknown>(`/mailboxes/${encodeURIComponent(id)}/self-check`),

  /**
   * THE FILINGS THAT WAIT on one mailbox, and the two presses on them (Settings → Mailboxes). The
   * read is counts, folder names, instants and classes, narrowed by the pane
   * (`shell/MailboxFilings.tsx`); neither press moves mail.
   */
  filings: (id: string) => api<unknown>(`/mailboxes/${encodeURIComponent(id)}/filings`),
  retryFilings: (id: string, folder: string) =>
    api<{ reset: number; skipped: number }>(`/mailboxes/${encodeURIComponent(id)}/filings/retry`, { method: "POST", body: { folder } }),
  leaveFilings: (id: string, folder: string, through: string) =>
    api<{ settled: number; remaining: number }>(`/mailboxes/${encodeURIComponent(id)}/filings/leave`, { method: "POST", body: { folder, through } }),

  /**
   * Ask Cloud to organize a mailbox it stood down from. It authorizes ONE attempt and does not win anything: the
   * worker reads the claim on its next pass and decides. If another install is still renewing and outranks us, this
   * side stays a reader and the authorization is spent with it. Step-up-gated — it decides who moves somebody's mail,
   * and the body may carry a mailbox password. RENAMED from `takeover`. The old name was true of the only case that
   * existed — wresting a mailbox back from another install — and false of the case that is now the common one: the
   * FIRST consent, where there is nobody to take it over from. Both halves are one ceremony and one route.
   */

  /**
   * `imap.pass` re-proves the login before anything is written, for the claim-back whose stored password the provider
   * has since invalidated; `screening` carries the onboarding window, which must ride the same transaction as the
   * consent because the window is measured from a baseline the consent is what writes.
   */
  organize: (id: string, body: {
    imap?: { pass: string };
    screening?: { dormancyDays?: number; scope?: "window" | "all_time" };
    /** `"join"` yields to a live claim; absent is the takeover the Settings button means. */
    intent?: "join" | "takeover";
    /** The press was made on the window step, which named what agreeing screens. */
    screenBacklog?: true;
    /** Cancels the request (first-run's bounded press); never sent. */
    signal?: AbortSignal;
  } = {}) => {
    const { signal, ...sent } = body;
    return api<MailboxTakeover>(`/mailboxes/${id}/organize`, { method: "POST", body: sent, ...(signal ? { signal } : {}) });
  },

  /**
   * WHAT AGREEING WILL SCREEN, read before the press: this mailbox's letters inside the window from
   * senders nobody decided about, the person's own filing left out. The organizer moves the same set.
   */
  organizeCount: (id: string, screening: { dormancyDays?: number; scope?: "window" | "all_time" }) => {
    const q = new URLSearchParams({ mailboxId: id });
    if (screening.dormancyDays !== undefined) q.set("dormancyDays", String(screening.dormancyDays));
    if (screening.scope !== undefined) q.set("scope", screening.scope);
    return api<OrganizeDecisionCountWire>(`/screener/unscreened/count?${q.toString()}`);
  },

  /** How many senders wait with mail in this mailbox: the queue's total, narrowed to it. */
  waitingCount: (id: string) =>
    api<WaitingCountWire>(`/screener/waiting/count?${new URLSearchParams({ mailboxId: id }).toString()}`),

  /**
   * STOP ORGANIZING THIS MAILBOX HERE, AND KEEP THE MAIL. The mirror of {@link organize}, and NOT step-up-gated,
   * which is the asymmetry worth stating rather than smoothing over. A second factor guards the direction that TAKES
   * CONTROL of somebody's mail; this direction gives it up, keeps every credential and every message, and is
   * reversible with one press of the button beside it. Gating it would mean a person who has lost their second factor
   * cannot stop a machine from filing their mail. It records the request and does not perform it: the claim lives in
   * the mailbox itself, so only the process holding that connection can give it up. `requested` is answered 202 for
   * that reason — the ceasing happens on the organizer's next pass, within a minute.
   */
  release: (id: string) =>
    api<MailboxRelease>(`/mailboxes/${id}/release`, { method: "POST", body: {} }),

  /**
   * ACKNOWLEDGE THE ORGANIZER NOTICE ON ONE MAILBOX — the "Mark read" press.
   *
   * Stamps one instant on the caller's own row, and the line is gone from every door on its next
   * poll because every door derives it from the same comparison. Idempotent by construction: a
   * repeat press re-stamps the same acknowledgement, which only makes it more durable.
   *
   * Returns the updated row, so the pressing client settles at once instead of waiting a poll to
   * see its own press take.
   */
  dismissOrganizerNotice: (id: string) =>
    api<MailboxDTO>(`/mailboxes/${id}/organizer-notice/dismiss`, { method: "POST", body: {} }),

  /** The person's answer to the gap offer (mail 0151, 0158): file and screen the counted letters, or leave them. */
  answerGapLetters: (id: string, answer: { file: boolean; count: number; strangers: number }) =>
    api<{ outcome: string; mailbox: MailboxDTO }>(`/mailboxes/${id}/gap-letters`, { method: "POST", body: answer }),

  /**
   * BEGIN the Microsoft consent ceremony. Returns the URL to navigate to at TOP LEVEL. It is a URL and not a redirect
   * this call follows, and that is not a style choice: a `fetch` cannot follow a cross-origin redirect AND change the
   * document, and Microsoft's consent screen sets `X-Frame-Options`, so an iframe is impossible and a popup is
   * blocked in the common case. The caller does `window.location.assign(authorizeUrl)`. `mailboxId` is a
   * reconnect's: the right Microsoft account is offered first, and the sign-in is for that mailbox alone. The address
   * in Microsoft's `id_token` says who signed in, and one that is not this mailbox's is refused with nothing changed.
   * 503 `oauth_unconfigured` is a first-class answer: the deployment has not finished setting the Entra application
   * up. The caller renders the server's sentence, as everywhere else.
   */
  oauthStart: (b: { mailboxId?: string; returnTo?: string } = {}) =>
    api<{ authorizeUrl: string; state: string }>("/mailboxes/oauth/microsoft/start", { method: "POST", body: b }),

  /**
   * IS THE OUTLOOK DOOR ARMED ON THIS DEPLOYMENT — a boolean, and NOTHING about the registration.
   *
   * The pane reads this before it renders the per-row "Reconnect Microsoft" action,
   * so a deployment whose operator has not finished setting the Entra application up shows no button
   * that would then answer 503. The server resolves availability from the SAME `resolveOAuthProviderConfig`
   * the admin console and `…/start` use — but returns only `available`: the client id, the tenant and
   * the secret never cross to the browser. Read once on mount, not polled; it changes only when an
   * operator saves the console form.
   */
  oauthAvailability: () =>
    api<{ available: boolean; device?: boolean }>("/mailboxes/oauth/microsoft/availability"),

  microsoftAdminApproval: (expectedOwner?: string) =>
    api<{ adminApprovalUrl?: string }>("/mailboxes/oauth/microsoft/availability?approval=1", { expectedOwner }),

  /**
   * BEGIN THE DEVICE-CODE CEREMONY — the door an install that is not ohmail.app connects Outlook through, and the
   * only one available to a server whose operator has no Entra registration. There is no URL to navigate to and no
   * redirect anywhere in this flow. The answer is a short code and a URL the person opens themselves, on whatever
   * device they like; the tokens are issued straight to their own server. The caller renders the code and then drives
   * {@link deviceOAuthPoll}. `device` from {@link oauthAvailability} is the gate — offered only where a public client
   * is configured, so this is never a call that returns 503. 503 `oauth_device_unconfigured` is still a first-class
   * answer for the race where an operator unsets the variable mid-ceremony, and its sentence names the variable, as
   * the server's sentences always do.
   */
  deviceOAuthStart: (opts: Pick<RequestOptions, "expectedOwner" | "expectedFamily" | "signal"> = {}) =>
    api<{
      state: string; userCode: string; verificationUri: string;
      expiresAt: string; intervalMs: number;
    }>("/mailboxes/oauth/microsoft/device/start", { ...opts, method: "POST", body: {} }),

  /**
   * ONE POLL. Called repeatedly at the cadence the SERVER states, never at one this client picks. `retryAfterMs` is
   * authoritative: the interval belongs to Microsoft (RFC 8628 §3.5 — `slow_down` widens it cumulatively) and the
   * client id being throttled is shared by every install using the public registration, so a client that polled
   * faster would degrade the flow for other people's servers. The server refuses an early poll outright without
   * spending a request on Microsoft, so ignoring this value buys nothing anyway — it is stated so the honest client
   * and the enforced behaviour are the same thing. `status` is the whole state machine. `pending` re-arms; `declined`
   * and `expired` are terminal and not errors — somebody said no, or ran out of time; `granted` carries the stored
   * mailbox.
   */
  deviceOAuthPoll: (b: { state: string }, opts: Pick<RequestOptions, "expectedOwner" | "expectedFamily" | "signal"> = {}) =>
    api<{
      status: "pending" | "declined" | "expired" | "granted";
      retryAfterMs?: number;
      expiresAt?: string;
      userCode?: string;
      verificationUri?: string;
      mailbox?: MailboxDTO;
      created?: boolean;
    }>("/mailboxes/oauth/microsoft/device/poll", { ...opts, method: "POST", body: b }),

  /**
   * FINISH it — the SAME-SITE half, and the reason the ceremony is three steps rather than two. `tf_session` is
   * `SameSite=Strict`, so the browser withholds it on the cross-site top-level navigation back from Microsoft: the
   * API's `GET …/callback` cannot see a session and does not try to. It bounces the browser here instead, and THIS
   * call — same-origin, cookie and CSRF header both present — is where the ceremony is spent, the session's account
   * is checked against the one that started it, and the mailbox is stored. Single-use: a second call with the same
   * `state` is 400, which is what makes a replayed redirect (a refresh, a shared link) harmless rather than a second
   * mailbox.
   */
  oauthComplete: (b: { state: string; code: string }) =>
    api<{ mailbox: MailboxDTO; created: boolean; returnTo: string | null }>(
      "/mailboxes/oauth/microsoft/complete", { method: "POST", body: b },
    ),

  /** Gmail by "Sign in with Google": the same three steps as Microsoft's, at Google's door. Only `available` crosses. */
  /** `gate`: who may start a new sign-in (paid plans only, or nobody any more); absent from an older server. */
  googleAvailability: () =>
    api<{ available: boolean; gate?: "open" | "paid_plan" | "admin_required" | "full" }>("/mail/oauth/google/availability"),
  googleStart: (b: { mailboxId?: string; returnTo?: string } = {}) =>
    api<{ authorizeUrl: string; state: string }>("/mail/oauth/google/start", { method: "POST", body: b }),
  googleComplete: (b: { state: string; code: string }) =>
    api<{ mailbox: MailboxDTO; created: boolean; returnTo: string | null }>(
      "/mail/oauth/google/complete", { method: "POST", body: b },
    ),
};

/** One organizer holding a claim, as `GET /mailboxes/:id/organizer` reports it. */
export interface OrganizerHolder {
  kind: "local" | "cloud" | "unknown";
  /** The machine, as its own install named itself. `null` when the claim carried no name. */
  displayName: string | null;
  heartbeatAt: string;
  /** Still renewing. `false` means it stopped and left the claim behind. */
  active: boolean;
}

export interface OrganizerPeek {
  state: "none" | "held" | "stopped";
  /** Freshest first. */
  holders: OrganizerHolder[];
  /** Claims present but unreadable — evidence somebody claimed, which is why `state` is not `none`. */
  unreadable: number;
}

/** `GET /screener/unscreened/count` — what agreeing will screen (`organizeDecisionCount`). */
export interface OrganizeDecisionCountWire {
  letters: number;
  senders: number;
  /** The whole set; above `letters` when the move bound cuts it. */
  total: number;
  /** False when the walk's page bound stopped it, so `total` is a floor. */
  complete: boolean;
  max: number;
  /** False while the first import is still reading the mailbox: a count so far. */
  mirrored: boolean;
}

/** `GET /screener/waiting/count` — the waiting senders with held mail in one mailbox. */
export interface WaitingCountWire {
  senders: number;
}

export type MailboxTakeover =
  | { outcome: "authorized"; previousReason: string }
  | { outcome: "already_organizing" }
  | { outcome: "disconnected" };

/**
 * What "stop organizing here" answered.
 *
 * `not_organizing` is a SUCCESS and not a refusal: a request to stop organizing a mailbox this
 * install does not organize has already got what it asked for, and it is also where a second
 * press lands, because the first one's gate demotes the row within a cycle.
 */
export type MailboxRelease =
  | { outcome: "requested" }
  | { outcome: "not_organizing" }
  | { outcome: "disconnected" };

// ── Saved settings found on a mailbox (the portable organizer profile) ───────────────────

/** The header the import status read carries its fingerprint in (`packages/api`'s route reads it first). */
const PROFILE_FINGERPRINT_HEADER = "x-ohmail-profile-fingerprint";

export const profileImport = {
  candidate: (mailboxId: string, expectedOwner?: string) =>
    api<ProfileImportCandidateWire>(`/mailboxes/${mailboxId}/profile-import`, { expectedOwner }),
  /**
   * Apply, on explicit confirmation only. The server re-reads the mailbox and refuses
   * (409 `profile_changed`) if the document no longer matches the fingerprint the user saw.
   * `signatureReplaces` is the offer's receipt, sent only when the card said the copy's signature
   * replaces the one on this mailbox.
   */
  apply: (mailboxId: string, fingerprint: string, signatureReplaces?: string, expectedOwner?: string) =>
    api<ProfileImportAppliedWire | ProfileImportPendingWire>(`/mailboxes/${mailboxId}/profile-import`, {
      method: "POST", expectedOwner,
      body: signatureReplaces === undefined ? { fingerprint } : { fingerprint, signatureReplaces },
    }),
  /**
   * Where a press answered 202 stands; asked on the settings doorbell until it is terminal. The
   * fingerprint is a hash of the settings, so it travels in a header and never in the URL; an older
   * server reads only the query and refuses the bare path `validation_failed`, so it is asked once
   * more that way.
   */
  status: async (mailboxId: string, fingerprint: string, expectedOwner?: string): Promise<ProfileImportStatusWire> => {
    const path = `/mailboxes/${mailboxId}/profile-import/status`;
    try {
      return await api<ProfileImportStatusWire>(path, { expectedOwner, headers: { [PROFILE_FINGERPRINT_HEADER]: fingerprint } });
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 400 && err.code === "validation_failed")) throw err;
      return api<ProfileImportStatusWire>(`${path}?fingerprint=${encodeURIComponent(fingerprint)}`, { expectedOwner });
    }
  },
  /**
   * Keep local. Durable — the same content never asks again, on this or any later visit —
   * and inert: nothing is applied and nothing in the mailbox is touched. A `newer` notice is
   * dismissed by the refused version instead, since there is no readable content to name.
   */
  decline: (mailboxId: string, subject: { fingerprint?: string; v?: number }, expectedOwner?: string) =>
    api<{ dismissed: boolean }>(`/mailboxes/${mailboxId}/profile-import/decline`, {
      method: "POST", body: subject, expectedOwner,
    }),
  /**
   * "Save this ohmail's settings to the mailbox": the organizer overwrites the named document at
   * its next flush. Applies nothing and never dials.
   */
  replace: (mailboxId: string, fingerprint: string, expectedOwner?: string) =>
    api<{ replaced: boolean }>(`/mailboxes/${mailboxId}/profile-import/replace`, {
      method: "POST", body: { fingerprint }, expectedOwner,
    }),
};

// ── The account itself ───────────────────────────────────────────────────────────────────

/**
 * What `GET /account/access` answers.
 *
 * `mailboxes: null` is UNBOUNDED, never unknown — the port's own convention, and the reason an
 * unmetered host answers `metered: false` rather than a number nobody set.
 */
export type AccountAccess =
  | { metered: false; aiUsage?: import("@ohmail/wire").MonthlyAiUsage }
  | {
      metered: true;
      canAddMailbox: boolean;
      mailboxes: number | null;
      /**
       * May this account use AI at all. OPTIONAL, because an older server does not say — and
       * "did not say" is not "no": a caller that reads an absent field as `false` would put an
       * AI-off sentence in front of an account whose AI is on.
       */
      aiEnabled?: boolean;
      aiUsage?: import("@ohmail/wire").MonthlyAiUsage;
      aiCredits?: unknown;
      /**
       * WHERE THE ACCOUNT STANDS, for the banner above the app. Absent from a server that
       * predates the wall, and absent draws nothing — the banner has no state to name.
       */
      lifecycle?: AccountLifecycle;
      /** A running trial's day and length, measured by the service. */
      trialProgress?: { day: number; total: number };
      /**
       * THE VERDICT ITSELF, from the one the gate reads. Absent from an older API, and absent is
       * neither: a wall lifts on `"open"` and on nothing else.
       */
      access?: "open" | "refused";
      /** The subscription page, when the refused arm named one. */
      manageUrl?: string;
      /** Where the settings document is served, when this server serves one. */
      exportPath?: string;
      /**
       * THE ONE-TIME CATCH-UP, answered on the first open read after a closure and never again.
       * `since` is when the wall stood the mailboxes down, else when the account closed. No count.
       */
      caughtUp?: { since: string };
      /**
       * THE PERSON'S STORED LETTER TEXT against the plan's cap, for a metered account with a cap.
       * Untyped on the wire: read it through {@link accessStorage}, never directly.
       */
      storage?: unknown;
    };

export function accessAiCredits(a: AccountAccess | null | undefined): AiCredits | null {
  return a?.metered && a.access === "open" ? aiCreditsOf(a.aiCredits, a.lifecycle) : null;
}

/** The answer's storage block, narrowed (`shell/storage-state.ts`), or `null` where there is none. */
export function accessStorage(a: AccountAccess | null | undefined): StorageFacts | null {
  return a != null && a.metered ? storageFactsOf(a.storage) : null;
}

/**
 * What `DELETE /mailboxes/:id?erase=1` answers — 202, with what the erasure WILL remove. The
 * request stamps the mailbox and a worker pass sweeps it; the list row carries
 * `erasure.remaining` until the pass is done and then leaves the list. `erasing: false` is a
 * repeat on an erasure already finished. `draftsUnanchored` counts drafts in OTHER mailboxes that
 * kept their text and lost the reply link.
 */
export interface MailboxErasure {
  erasing: boolean;
  mailboxId: string;
  messages: number;
  drafts: number;
  draftsUnanchored: number;
  retained: string;
}

/** What `DELETE /account` answers. Every field is stated on the confirmation screen. */
export interface ErasureResult {
  erased: boolean;
  /** The account is signed out and its stored data is being removed. */
  accepted?: true;
  /** Absent with `tables` when the deletion was confirmed by a read after its own answer was lost. */
  usersErased?: number;
  /** Rows removed per table — the operator's audit line, not something the UI enumerates. */
  tables?: Record<string, number>;
  /** The server's own sentence about what survives. Shown verbatim, never paraphrased. */
  retained: string;
  /**
   * What happened to a paid subscription. `cancel_failed` is the one value the screen must
   * shout about: the account is erased either way, and the customer no longer has a session
   * with which to discover that Stripe refused.
   */
  subscription: "none" | "cancelled" | "cancel_failed";
}

/** `GET`/`PATCH /account/ai` — the managed-AI switch, stored on `accounts.ai_enabled`. */
export const aiSettings = {
  get: (expectedOwner?: string) => api<{ aiEnabled: boolean }>("/account/ai", { expectedOwner }),
  set: (aiEnabled: boolean, expectedOwner?: string) =>
    api<{ aiEnabled: boolean }>("/account/ai", { method: "PATCH", body: { aiEnabled }, expectedOwner }),
};

/** The wire shape of `GET/PATCH /account/screening` — the editable Ohbox preference. */
export type ScreeningPreferenceWire = import("@ohmail/app/host").Payloads.ScreeningPreference;

/**
 * `GET`/`PATCH /account/screening` — "what deserves my Ohbox". The PATCH sends only the axes the
 * caller changed: an omitted key is left untouched, an explicit `null` reverts that axis to default.
 */
export const screeningSettings = {
  get: (expectedOwner?: string) => api<ScreeningPreferenceWire>("/account/screening", { expectedOwner }),
  set: (body: import("@ohmail/app/host").Payloads.ScreeningChange, expectedOwner?: string) =>
    api<ScreeningPreferenceWire>("/account/screening", { method: "PATCH", body, expectedOwner }),
  readLearning: (mailboxId: string, expectedOwner: string) =>
    api<import("@ohmail/wire").ScreenerLearningView>(`/account/screening?learningMailbox=${encodeURIComponent(mailboxId)}`, { expectedOwner }),
  changeLearning: (mailboxId: string, learningEdit: import("@ohmail/wire").ScreenerLearningEdit, expectedOwner: string) =>
    api<import("@ohmail/wire").ScreenerLearningView>("/account/screening", {
      method: "PATCH", body: { learningMailbox: mailboxId, learningEdit }, expectedOwner,
    }),
  readNeedsAction: (expectedOwner?: string) =>
    api<import("@ohmail/wire").NeedsActionView>("/account/screening?needsAction=1", { expectedOwner }),
  changeNeedsAction: async (needsActionEdit: import("@ohmail/wire").NeedsActionEdit, expectedOwner = boundApiOwner()) => {
    const headers = { "Idempotency-Key": crypto.randomUUID() };
    const send = () => api<import("@ohmail/wire").NeedsActionView>("/account/screening", {
      method: "PATCH", body: { needsActionEdit, compact: true }, headers, expectedOwner,
    });
    try {
      return await send();
    } catch (error) {
      // Re-enter the account checks with the same press after losing the connection or response body.
      if (!(error instanceof ApiError && error.status === 0 && error.code === OFFLINE_CODE)
        && !(error instanceof TypeError)) throw error;
      return send();
    }
  },
};

/** One message the Screener filed on its own, still where it put it (`GET /screener/auto-filed`). */
export interface AutoFiledItemWire {
  messageId: string;
  from: string | null;
  subject: string | null;
  /** The pile the pass filed it to. */
  to: string;
  filedAt: string;
  /** `impersonation`: it claimed a company it cannot be from (`brand`). Absent from an older server. */
  why?: "impersonation" | null;
  brand?: string | null;
}

/** The read: the newest automatic filings still in place, and whether more are behind them. */
export interface AutoFiledWire {
  items: AutoFiledItemWire[];
  more: boolean;
}

/**
 * `GET /screener/auto-filed` and `POST /screener/auto-filed/undo` — what the Screener filed on its
 * own, and putting it back. Put back returns each message to the Screener, desired state only,
 * and the pass never files it again; `requested` are the ones sent to the install that organizes.
 */
export const screenerAutoFiled = {
  // A body that is not a page is no filing: an older server answers 404, never a list to render.
  get: async (expectedOwner?: string): Promise<AutoFiledWire> => {
    const w = await api<Partial<AutoFiledWire> | null>("/screener/auto-filed", { expectedOwner });
    return { items: Array.isArray(w?.items) ? w.items : [], more: w?.more === true };
  },
  undo: (messageIds: readonly string[], expectedOwner?: string) =>
    api<{ putBack: string[]; requested: string[] }>("/screener/auto-filed/undo", {
      method: "POST", body: { messageIds: [...messageIds] }, expectedOwner,
    }),
};

/** What `GET /consent` answers: where an account stands in onboarding, and the dial it counts with. */
/** One `screeningByMailbox` entry of `GET /consent`. */
export interface ScreeningWindowWire {
  baselineAt: string | null;
  dormancyDays: number;
  scope: "window" | "all_time";
  source: "own" | "organizer" | "unread" | "unstated";
  holder: { kind: string | null; name: string | null; since: string | null } | null;
  asOf: string | null;
}

export interface ConsentStateWire {
  faultReports?: boolean;
  faultReportsAsked?: boolean;
  screenerAcknowledgements?: number;
  /** ISO timestamp, or null while the seed review has never been confirmed. */
  seedConfirmedAt: string | null;
  screeningResetAt: string | null;
  /**
   * The dormancy window in days. ALWAYS a number — the server substitutes the product default
   * for an account that has never moved it, because a client cannot partition with a null.
   */
  dormancyDays: number;
  /**
   * WHEN this account finished screening its backlog — the instant the dormancy window is measured back from — or
   * null for "never decided anything, measure from now" (mail 0056). Optional in the type, and the three states
   * collapse the way {@link autoSuggestAt}'s do rather than the way `blockRemoteImagesAt`'s do NOT: `null` (a server
   * that read the row and found no baseline) and `undefined` (an API deployed before mail 0056) both mean the client
   * partitions with the sliding window, which is what it did before this field existed. Nothing here is a safety
   * branch — the worst case of not knowing is the old churn, not somebody's mail being hidden. The one thing a reader
   * must not do is invent a baseline for either state. It is the SECOND half of the cutline arithmetic and must be
   * read together with {@link dormancyDays}: cutoff = `(screeningBaselineAt ?? now) - dormancyDays`.
   */
  screeningBaselineAt?: string | null;
  /**
   * WHEN auto-suggest was turned on, or null for off — and `undefined` from an API deployed
   * before mail 0040, which must read the same as null.
   *
   * Optional in the type on purpose. The three states a client can be in are "off", "on since
   * T", and "this deployment does not have the field", and only the second of them may spend
   * money, so the other two collapse safely into one branch. Typing it as required would make
   * the pre-0040 deployment a type lie the reader has to remember to handle.
   */
  autoSuggestAt?: string | null;
  /**
   * WHEN the act on suggestions was turned on, `null` for off, and `undefined` from an
   * API before it — a door with no such switch, so the control is not drawn.
   */
  autoActAt?: string | null;
  /**
   * WHEN this account opted OUT of loading remote images automatically, or null for the product
   * default — which is that they load, through the proxy.
   *
   * Optional in the type, and the three states are NOT interchangeable here the way
   * {@link autoSuggestAt}'s are. `null` is a server that read the row and found no opt-out ⇒ auto.
   * `undefined` is an API deployed before mail 0048, which cannot have read the row at all ⇒
   * MANUAL, the same answer a failed fetch gets. Collapsing them would load remote content on
   * behalf of somebody whose stored preference this build never saw.
   */
  blockRemoteImagesAt?: string | null;
  /**
   * WHEN this account asked for tracking pixels to LOAD, or null for the default (blocked) — and
   * `undefined` from an API deployed before mail 0072. Unlike the field above, `null` and
   * `undefined` may be read as ONE answer: both are "blocked", and the collapse is safe because
   * blocked is the protective posture — a client that cannot tell refuses a beacon, never fetches
   * one.
   */
  loadTrackingPixelsAt?: string | null;
  /**
   * WHEN "Use folders" was turned on, or null for off — and `undefined` from an API deployed
   * before the folders feature, which must read the same as null (the pre-feature interface is
   * exactly what such a server serves). Optional in the type for `autoSuggestAt`'s reason: the
   * two absent states collapse safely into "off".
   */
  foldersEnabledAt?: string | null;
  /**
   * PER-MAILBOX "Use folders" — only the EXCEPTIONS travel: `{ mailboxId: instant switched
   * off }` (FOLDERS-SPEC.md §17). A mailbox absent from the map participates; an absent map
   * (an API deployed before mail 0073) reads as "no exceptions", which is the same picture
   * that server actually serves.
   */
  folderMailboxesOff?: Record<string, string>;
  /**
   * PER-MAILBOX SIGNATURES — `{ mailboxId: text }`, only the mailboxes that HAVE one (mail
   * 0075). A mailbox absent from the map signs with nothing, which is the resting state; an
   * absent MAP (an API deployed before mail 0075) reads the same way, which is the picture
   * such a server actually serves.
   */
  signatures?: Record<string, string>;
  /**
   * PER-MAILBOX SIGNATURE MARKUP (mail 0098) — only the mailboxes whose signature has
   * formatting. Optional like the map above and for the same reason: a host too old to have
   * the column omits it, which reads as "nothing here has formatting" and is the picture
   * that server serves.
   */
  signaturesHtml?: Record<string, string>;
  /**
   * WHOSE signature each mailbox is showing — `"organizer"` only where a published document
   * exists, `"local"` otherwise. Optional like the two maps above: a host too old to answer it
   * omits it, and every mailbox then reads LOCAL, which is what the editor did before a reader
   * could be shown somebody else's sign-off at all. The report renders on a positive fact.
   */
  signatureSources?: Record<string, "organizer" | "local">;
  /**
   * WHEN this account turned OFF auto-unsubscribe on screen-out, or null for the product default — which is that
   * screening a sender out, or marking them spam, also sends the sender's one-click unsubscribe request. Optional,
   * and here `null` and `undefined` ARE the same answer, unlike {@link blockRemoteImagesAt} one field up. Both mean
   * "no stored opt-out has reached this build", and both must resolve to the SAME branch — ON — because what the
   * client does with this value is decide whether to TELL somebody, before they click, that a screen-out will also
   * leave the sender's list. The server has its own copy and will act on it regardless, so a client that resolved "I
   * do not know" to OFF would drop the disclosure of an irreversible request that is still going out. Collapsing them
   * is the correct direction, not the convenient one.
   */
  blockAutoUnsubscribeAt?: string | null;
  /**
   * THE ACCOUNT'S INTERFACE LANGUAGE — `'de'`, or `null` for "this account has no preference". Optional, and here
   * `null` and `undefined` genuinely ARE the same answer, unlike {@link blockRemoteImagesAt} one field up: both mean
   * "nothing from the account, so keep whatever language this device remembered". An API too old to carry the field
   * and an account that never opened the selector leave the reader in exactly the same place, and neither may
   * override a device — so collapsing them is correct rather than convenient. A string that is not a supported locale
   * cannot arrive: the column's CHECK closes the set and `consentSettings` refuses an unsupported value on the read
   * side as well. The client normalises anyway (`normalizeLocale`), because a boot path that trusts a wire string is
   * one deploy skew away from asking for a catalogue that does not exist.
   */
  locale?: string | null;
  /**
   * THE ACCOUNT'S APPEARANCE FACE — `'paper' | 'mono'`, or `null` for "no account-wide
   * choice". Optional with `locale`'s collapse: an API too old to carry the field and an
   * account that never chose leave the reader in the same place — the DEVICE resolves its own
   * default (its pin, then paper; `ThemeProvider` owns the order). Unlike locale, `'paper'`
   * remains a real stored value for account-wide choice compatibility.
   */
  themeFace?: string | null;
  /**
   * THE WALL CLOCK RESURFACED MAIL COMES BACK AT — `'HH:MM'` where the reader is, or `null` for
   * "this account has never chosen one" (mail 0110). Optional with `locale`'s collapse: an API
   * too old to carry the field and an account that never chose leave the reader in the same
   * place — the product's 09:00, which is the hour every horizon minted before this existed.
   */
  resurfaceTime?: string | null;
  draftReplies?: boolean;
  /**
   * WHEN THE FIRST-RUN FLOW WAS LAST LEFT — finished or cancelled — or `null` for "never" (mail 0083). The last of
   * the onboarding truth-conditions, and the only one about the flow itself rather than about the mailbox. Optional,
   * and `null` and `undefined` collapse to the SAME branch — open the flow — which is the correct direction rather
   * than the convenient one. An API too old to carry the column and an account that has never been through the flow
   * leave the reader in the same place, and the cost of being wrong that way is an overlay with a Cancel on it.
   * Resolving an unknown to "completed" would be the expensive mistake: it hides first-run setup from an account that
   * has never seen it, and there is no other route into consent on the standalone door.
   */
  onboardingCompletedAt?: string | null;
  /**
   * THE SCREENING MODE — `'window'` (the cutline is `screeningBaselineAt − dormancyDays`) or
   * `'all_time'` (no cutline; nothing is filed to History unscreened). Mail 0083.
   *
   * Optional, and `undefined` reads as `'window'`: an API deployed before the column serves
   * exactly the windowed behaviour every client had before the mode existed, so the absent case
   * is not a guess. It is the THIRD half of the cutline arithmetic and must be read with
   * {@link dormancyDays} and {@link screeningBaselineAt} — a client holding two of the three
   * partitions its mirror differently from the server that counted for it.
   */
  screeningScope?: "window" | "all_time";
  /**
   * THE WINDOW EACH MAILBOX IS SCREENED BY, and whose (RULING-026): `own` where this door's install
   * organizes it, `organizer` the organizer's published window, `unread`/`unstated` the folder
   * whole. Absent from an older server, which partitions with the three fields above.
   */
  screeningByMailbox?: Record<string, ScreeningWindowWire>;
  /** The server's sender counts — present only when the read asked for them with `?counts=1`. */
  counts?: {
    decidedSenders: number;
    activeUndecidedSenders: number;
    dormantUndecidedSenders: number;
  };
  /** On a reader: where this install's last dormancy change went. Absent: nothing to say. */
  dormancyChange?: TravelledChangeWire;
  /** On a reader: the same, per mailbox this install does not organize, for its signature. */
  signatureChanges?: Record<string, TravelledChangeWire>;
}

export interface SeedCandidateWire {
  address: string;
  name: string | null;
  messages: number;
  lastWrittenAt: string | null;
  alreadyDecided: boolean;
}

export interface SeedReviewWire {
  candidates: SeedCandidateWire[];
  excluded: Array<{ address: string; reason: "robot-recipient" | "machine-sent" | "own-address" }>;
  scannedMessages: number;
  truncated: boolean;
  /** When the server read this list; a confirm hands it back. Absent from a server that does not say. */
  readAt?: string;
}

/**
 * Onboarding consent — the sent-mail seed, the dormancy dial and the screening reset. `dormancyDays` reaches the
 * client HERE rather than through the sync feed, and deliberately: it is one integer per account that moves about as
 * often as somebody changes their mind about what "recent" means. Growing the delta vocabulary for it would mean a
 * new entity type in every change-log writer, in the wire union and in the mirror, for a value with no history worth
 * replaying and no delete to represent. The precedent is the one the schema already documents for per-account
 * settings tables: served over REST, refetched. The dial IS writable, through {@link consent.setDormancyDays} →
 * `PATCH /consent/settings`, which shares one route with {@link consent.setAutoSuggest}: two independent knobs,
 * field-present ⇒ acted-on.
 */

/**
 * The write echoes the EFFECTIVE window back (always a number), and the caller sets its hook state from that echo so
 * the open tab re-partitions with the value the server actually stored. It is a settings write only — the dial
 * changes what the Screener SHOWS, never where mail lives.
 */
/**
 * WAKE REGISTRATIONS — the three calls that let this browser be woken while it is closed. `vapidKey` comes FIRST and
 * is not optional: a browser subscribes by handing its push service a server's public key, and from then on renders
 * only wakes signed by the matching private half. The key is per-deployment — the hosted service, an operator's own
 * install — so it has to be asked for rather than compiled in. A deployment with no keypair answers `null`, which is
 * a supported state and not a failure: the app says so and does not subscribe. `subscribe` sends the three values a
 * `PushSubscription` yields and nothing else. No device name, no locale, no account field — the row is keyed by the
 * endpoint, and the session is what says whose it is.
 */
export const push = {
  vapidKey: () => api<{ publicKey: string | null }>("/push/vapid-key"),
  subscribe: (endpoint: string, p256dh: string, auth: string, scope?: { expectedOwner?: string; expectedFamily?: string }) =>
    api<{ id: string }>("/push/subscriptions", {
      ...scope,
      method: "POST",
      body: { transport: "webpush", endpoint, p256dh, auth },
    }),
  /**
   * Idempotent by intent: a 404 means the row is already gone, which is the desired state.
   * `signingOutOf`: the sign-out press's pass for its own row (`RequestOptions`).
   */
  unsubscribe: (id: string, opts: { signingOutOf?: string; expectedOwner?: string; expectedFamily?: string } = {}) =>
    api<void>(`/push/subscriptions/${encodeURIComponent(id)}`, {
      method: "DELETE",
      ...opts,
    }),
};

export const consent = {
  state: (expectedOwner?: string) => api<ConsentStateWire & import("@trafficflow/core/ui-preferences").PreferenceProjection>("/consent", { expectedOwner }),
  /**
   * TURN AUTO-SUGGEST ON OR OFF. The only account setting this client can write. `enabled` is sent as a real boolean
   * because the route refuses anything else — an absent or non-boolean field is a 400 rather than a silent opt-out,
   * so a bug here surfaces as a refusal instead of as suggestions that quietly stopped. No `Idempotency-Key`: setting
   * a flag to the same value twice is the same state, and the only thing a replay moves is the recorded instant. The
   * response echoes what the DATABASE holds, so the caller updates from that rather than from what it asked for.
   */
  setAutoSuggest: (enabled: boolean, expectedOwner?: string) =>
    api<{ autoSuggestAt: string | null; autoActAt?: string | null }>("/consent/settings", {
      method: "PATCH",
      body: { autoSuggest: enabled },
      expectedOwner,
    }),
  /**
   * TURN THE ACT ON SUGGESTIONS ON OR OFF. ON needs auto-suggest; the route refuses it
   * 400 `auto_suggest_required` otherwise. The echo is what the database holds.
   */
  setAutoAct: (enabled: boolean, expectedOwner?: string) =>
    api<{ autoActAt: string | null }>("/consent/settings", {
      method: "PATCH",
      body: { autoAct: enabled },
      expectedOwner,
    }),
  /**
   * SET THE DORMANCY WINDOW — the cutline dial, on the SAME route as {@link consent.setAutoSuggest} with
   * `dormancyDays` in the body instead of `autoSuggest` (field-present ⇒ acted-on, so the two never touch each
   * other's column). AND "ALL TIME", WHICH IS THIS SAME DIAL'S OTHER ANSWER: `scope` is `'window'` (the cutline is
   * `screeningBaselineAt − dormancyDays`) or `'all_time'` (no cutline at all). It rides THIS call rather than one of
   * its own because the two are one answer to one question, and the server writes them in one upsert for the same
   * reason. Either argument may be omitted and omitted means UNTOUCHED, in both directions; the echo carries back
   * only the halves that were named. `days` is an integer 1–365, or `null` to revert to the product default.
   */

  /**
   * The server refuses anything outside the band with a 400 rather than storing a value that would later crash the
   * `GET /consent` read, and it NEVER stores the default itself — so the response's `dormancyDays` is the EFFECTIVE
   * window (a null store reads back as the default). The caller updates its hook from that echo, which is what
   * re-partitions the open tab.
   */
  setDormancyDays: (days: number | null | undefined, scope?: "window" | "all_time", expectedOwner?: string) =>
    api<{
      dormancyDays?: number; screeningScope?: "window" | "all_time"; dormancyChange?: TravelledChangeWire;
    }>("/consent/settings", {
      method: "PATCH",
      expectedOwner,
      body: {
        // FIELD-PRESENT ⇒ ACTED ON, so an unnamed half must not appear on the wire at all: a
        // `dormancyDays: undefined` would serialise away, but naming it explicitly is what
        // keeps "leave the other one alone" a property of the request rather than of JSON.
        ...(days !== undefined ? { dormancyDays: days } : {}),
        ...(scope !== undefined ? { screeningScope: scope } : {}),
      },
    }),
  /**
   * KEEP THE PER-MESSAGE "SHOW IMAGES" FLOW, OR LET IMAGES LOAD — the third knob on the same route (field-present ⇒
   * acted-on, so it never touches the other two columns). `blocked: true` stores the OPT-OUT; `false` clears it and
   * returns the account to the product default. The response echoes the stored instant (`null` when images load), and
   * the caller sets its state from that echo — a refused write must not be drawn as a move, and here a write drawn as
   * a move in the wrong direction would start loading remote content. The route refuses anything that is not a real
   * boolean, so a malformed body is a 400 rather than a silently cleared opt-out.
   */
  /**
   * TURN "USE FOLDERS" ON OR OFF — the folders feature's master toggle (FOLDERS-SPEC.md §6), on
   * the same route with `foldersEnabled` in the body (field-present ⇒ acted-on). It spends
   * nothing and writes nothing into the mailbox; the response echoes what the DATABASE holds,
   * and the caller updates from that rather than from what it asked for.
   */
  setFoldersEnabled: (enabled: boolean, expectedOwner?: string) =>
    api<{ foldersEnabledAt: string | null }>("/consent/settings", {
      expectedOwner,
      method: "PATCH",
      body: { foldersEnabled: enabled },
    }),
  /** Per-mailbox "Use folders" (FOLDERS-SPEC.md §17) — the echo is the WHOLE exceptions map. */
  setMailboxFoldersEnabled: (mailboxId: string, enabled: boolean, expectedOwner?: string) =>
    api<{ folderMailboxesOff: Record<string, string> }>("/consent/settings", {
      expectedOwner,
      method: "PATCH",
      body: { folderMailboxes: { [mailboxId]: enabled } },
    }),
  /**
   * Per-mailbox signature (mail 0075): a string stores it, `null` clears it — the echo is the
   * WHOLE map, and since mail 0098 BOTH maps, because a write to either changes both columns.
   *
   * `signatureHtml` carries the MARKUP shape and the server derives the text half from it. The
   * two ride DIFFERENT body fields and exactly one is sent: a request naming a mailbox in both
   * is refused before anything writes, so the caller's `null` text in the markup branch is not
   * a placeholder — it is the absence of the other shape.
   */
  setMailboxSignature: (
    mailboxId: string, signature: string | null, signatureHtml?: string | null, expectedOwner?: string,
  ) =>
    api<{
      signatures: Record<string, string>;
      signaturesHtml?: Record<string, string>;
      signatureSources?: Record<string, "organizer" | "local">;
      signatureChanges?: Record<string, TravelledChangeWire>;
    }>("/consent/settings", {
      expectedOwner,
      method: "PATCH",
      body: signatureHtml !== undefined
        ? { signaturesHtml: { [mailboxId]: signatureHtml } }
        : { signatures: { [mailboxId]: signature } },
    }),
  setBlockRemoteImages: (blocked: boolean, expectedOwner?: string) =>
    api<{ blockRemoteImagesAt: string | null }>("/consent/settings", {
      expectedOwner,
      method: "PATCH",
      body: { blockRemoteImages: blocked },
    }),
  /**
   * THE FIRST-RUN FLOW HAS BEEN LEFT — finished or cancelled (mail 0083), on the same route with
   * `onboardingCompleted` in the body (field-present ⇒ acted-on). It takes NO argument because the wire accepts only
   * `true`: there is no un-complete instruction, so a boolean parameter would be a control with an unreachable
   * position. Both endings call it, which is the ruling — the stamp answers "should this open by itself again", and
   * both answers to that are no. It is deliberately NOT the consent write. Consent, the baseline, the window and the
   * scope land together inside `POST /mailboxes/:id/organize`'s transaction; this is the flow's own bookkeeping, so a
   * cancel BEFORE consent records the cancel and authorises nothing.
   */
  completeOnboarding: () =>
    api<{ onboardingCompletedAt: string }>("/consent/settings", {
      method: "PATCH",
      body: { onboardingCompleted: true },
    }),
  /**
   * BLOCK TRACKING PIXELS (the default), OR LET THEM LOAD — mail 0072, the same route. `blocked:
   * true` clears the stored opt-out; `false` stores it. The response echoes `loadTrackingPixelsAt`
   * — the instant pixels were allowed, `null` while they are blocked.
   */
  setBlockTrackingPixels: (blocked: boolean, expectedOwner?: string) =>
    api<{ loadTrackingPixelsAt: string | null }>("/consent/settings", {
      expectedOwner,
      method: "PATCH",
      body: { blockTrackingPixels: blocked },
    }),
  /**
   * KEEP AUTO-UNSUBSCRIBE ON SCREEN-OUT, OR STOP IT — the fifth knob on the same route (field-present ⇒ acted-on, so
   * it never touches the other four columns). `blocked: true` stores the OPT-OUT; `false` clears it and returns the
   * account to the product default. The response echoes the stored instant (`null` when the pass runs), and the
   * caller sets its state from that echo: a refused write drawn as a move would tell somebody their lists are being
   * left alone while the server goes on leaving them, which is the one direction of this control that matters. The
   * route refuses anything that is not a real boolean, so a malformed body is a 400 rather than a silently cleared
   * opt-out.
   */
  setBlockAutoUnsubscribe: (blocked: boolean, expectedOwner?: string) =>
    api<{ blockAutoUnsubscribeAt: string | null }>("/consent/settings", {
      method: "PATCH",
      body: { blockAutoUnsubscribe: blocked },
      expectedOwner,
    }),
  /** Set the account's interface language. Null leaves each device's language in use. */
  setLocale: (locale: string | null, expectedOwner?: string) =>
    api<{ locale: string | null }>("/consent/settings", {
      expectedOwner,
      method: "PATCH",
      body: { locale },
    }).then((r) => r.locale),
  /** SET THE ACCOUNT-WIDE APPEARANCE FACE — the UI alias is translated to the established wire word. */
  setThemeFace: (themeFace: string | null, expectedOwner?: string) =>
    api<{ themeFace: string | null }>("/consent/settings", {
      expectedOwner,
      method: "PATCH",
      body: { themeFace: themeFace === "mono" ? "ohmarchy" : themeFace },
    }).then((result) => result.themeFace),
  /**
   * SET THE ACCOUNT'S RESURFACE TIME — the same route and the same echo rule as
   * {@link setThemeFace}. `'HH:MM'` stores it; `null` clears it back to the product's 09:00, and
   * is a legal argument rather than the same thing as omitting the field. The echo is what the
   * caller applies: a refused write must not leave a chooser showing an hour nothing stored.
   */
  setResurfaceTime: (resurfaceTime: string | null, expectedOwner?: string) =>
    api<{ resurfaceTime: string | null }>("/consent/settings", {
      expectedOwner,
      method: "PATCH",
      body: { resurfaceTime },
    }).then((r) => r.resurfaceTime),
  acknowledgeScreener: (acknowledgeScreener: ScreenerAcknowledgement, expectedOwner?: string) =>
    api<{ screenerAcknowledgements: number }>("/consent/settings", {
      expectedOwner, method: "PATCH", body: { acknowledgeScreener },
    }),
  changePreference: (preference: import("@trafficflow/core/ui-preferences").PreferenceOperation, id: string, expectedOwner?: string) =>
    api<import("@trafficflow/core/ui-preferences").PreferenceEntry>("/consent/settings", {
      expectedOwner, method: "PATCH", headers: { "Idempotency-Key": id }, body: { preference },
    }),
  setFaultReports: (faultReports: boolean, expectedOwner?: string) =>
    api<{ faultReports: boolean; faultReportsAsked: boolean }>("/consent/settings", {
      expectedOwner, method: "PATCH", body: { faultReports, faultReportsAsked: true },
    }),
  setDraftReplies: (draftReplies: boolean, expectedOwner?: string) =>
    api<{ draftReplies: boolean }>("/consent/settings", { expectedOwner, method: "PATCH", body: { draftReplies } }),
  /** The review list. Reads, and writes nothing — the list is an offer. */
  seedReview: (expectedOwner?: string) => api<SeedReviewWire>("/consent/seed", { expectedOwner }),
  /** Answers the review. The server keeps decisions already recorded if the request is retried. */
  confirmSeed: (addresses: string[], opts: SeedConfirmOptions = {}, expectedOwner?: string) =>
    api<{ rulesCreated: number; contactsCreated: number; declined: number; skipped: number }>(
      "/consent/seed",
      {
        method: "POST",
        /* The answer covers the list that was shown: its own read instant goes back with it. */
        body: { addresses, ...(opts.reviewedAt ? { reviewedAt: opts.reviewedAt } : {}) },
        expectedOwner,
        signal: opts.signal,
        ...(opts.idempotencyKey ? { headers: { "Idempotency-Key": opts.idempotencyKey } } : {}),
      },
    ),
  /** What a reset would leave physically moved. Safe to call before deciding to reset. */
  resetPreview: () =>
    api<{ unmoved: Array<{ folder: string; messages: number; observed: number }> }>("/consent/reset"),
  /** Step-up gated. The caller runs the second factor first, as `account.erase` does. */
  reset: () =>
    api<{
      rulesDeleted: number; contactsDeleted: number; screenerSuggestionsDeleted: number;
      learningSignalsDeleted: number;
      unmoved: Array<{ folder: string; messages: number; observed: number }>;
    }>("/consent/reset", { method: "POST" }),
};

/** The responder is replaced as one row, under the server's full-replace contract. */
type AwayRead = AnswerOf<"GET /away-responder">;

export interface AwayResponderWire {
  enabled: AwayRead["enabled"];
  body: AwayRead["body"];
  startsAt: AwayRead["startsAt"];
  endsAt: AwayRead["endsAt"];
  audience: AwayRead["audience"];
  throttle: AwayRead["throttle"];
  piles: AwayRead["piles"];
  updatedAt: AwayRead["updatedAt"];
  change?: NonNullable<AwayRead["change"]>;
}
export type AwayResponderSaveWire = AwayResponderSaveReading;

/** Reads and saves Away settings over the host transport. */
export interface AwayTransport {
  state: () => Promise<AwayResponderWire>;
  /** Answers {@link AwayResponderSaveWire}: the row, plus `pending` when the edit had to travel. */
  save: (next: Omit<AwayResponderWire, "updatedAt">) => Promise<AwayResponderSaveWire>;
}

type AwayRequest = RequestOf<"PUT /away-responder">;

export const away = {
  state: (expectedOwner?: string) => api<AwayRead>("/away-responder", { expectedOwner }),
  save: (next: AwayResponderEdit, expectedOwner?: string) => {
    const body: AwayRequest & OnlyNamesOf<typeof next, AwayRequest> = next;
    return api<AnswerOf<"PUT /away-responder">>("/away-responder", { method: "PUT", body, expectedOwner });
  },
};

/**
 * THE ACCESS READ, SHARED FOR THE SESSION — one request where there were one per mount.
 *
 * Keyed by the account marker, so a sign-in as somebody else in the same page load cannot be
 * handed the previous account's verdict. A REJECTION is never held: a billing endpoint having a
 * bad minute must not become this session's permanent answer. A `fresh` reader joins a read in
 * flight, and one issued inside {@link RETURN_DEBOUNCE_MS} — focus and visibility fire together,
 * and a wall and a strip ask on the same return — unless a write left this client since, because
 * a write (a confirmed payment, a connected mailbox) can change the answer.
 */
let accessHeld: {
  owner: string | null; answer: Promise<AccountAccess>; settled: boolean; at: number; writes: number;
} | null = null;

function accessRead(fresh: boolean): Promise<AccountAccess> {
  const owner = readOwner();
  const held = accessHeld;
  if (held !== null && held.owner === owner) {
    const joinable = !held.settled
      || (Date.now() - held.at < RETURN_DEBOUNCE_MS && held.writes === writesSent);
    if (!fresh || joinable) return held.answer;
  }
  // The page-only answer leaves this live verdict to its own gate.
  const answer = api<AccountAccess>("/account/access", starting() ? { asked: true } : undefined);
  const entry = { owner, answer, settled: false, at: Date.now(), writes: writesSent };
  accessHeld = entry;
  void answer.then(
    (a) => {
      entry.settled = true;
      if (accessHeld === entry && readOwner() === owner) noteVerdict(owner, a);
    },
    () => { entry.settled = true; if (accessHeld === entry) accessHeld = null; },
  );
  return answer;
}

/**
 * Every answer is the service's fresh word: published to the feed, stored for the next first
 * paint, an open one opens the stale-402 window, and a refused one raises the wall like a 402.
 */
function noteVerdict(owner: string | null, a: AccountAccess): void {
  publishAccess(owner, a);
  const verdict = verdictOf(a);
  if (verdict === null) return;
  // Read before it is overwritten: an open answer over a stored `closed` is the reopening.
  const lifted = readStoredVerdict(owner) === "closed";
  storeVerdict(owner, verdict);
  if (verdict === "open") {
    if (a.metered) markOpenVerdict(owner, Date.now(), lifted);
    return;
  }
  forgetOpenVerdict();
  const facts = refusedFactsOf(a);
  const sink = accessRefusedSink;
  if (facts !== null && sink !== null) {
    try { sink(facts); } catch { /* the answer stands either way */ }
  }
}

/**
 * THE ACCESS FEED — the latest answer this tab received, whoever asked for it, so the account
 * strip follows the wall's lift read, the first-paint gate and every pane. Per OWNER: a reader
 * whose owner is not the feed's reads nothing. It holds the one-time catch-up until it is put
 * away, because the service answers that once, to whichever reader asks first; kept per session
 * under `ohmail.lifecycle.<owner>.caughtUp`, the strip's own dismissal door, so a reload keeps it.
 */
export interface AccessFeed {
  owner: string | null;
  answer: AccountAccess;
  caughtUp: { since: string } | null;
  /** When this answer arrived. */
  at: number;
}

let feed: AccessFeed | null = null;
let heldCatchUp: { owner: string; since: string | null } | null = null;
const feedListeners = new Set<() => void>();

const catchUpKey = (owner: string): string => `ohmail.lifecycle.${owner}.caughtUp`;

function catchUpFor(owner: string | null): { since: string } | null {
  if (owner === null) return null;
  if (heldCatchUp?.owner !== owner) {
    let since: string | null = null;
    try {
      const raw = globalThis.sessionStorage?.getItem(catchUpKey(owner));
      since = typeof raw === "string" && raw.length > 0 ? raw : null;
    } catch { /* storage refused: nothing kept, nothing to say */ }
    heldCatchUp = { owner, since };
  }
  return heldCatchUp.since === null ? null : { since: heldCatchUp.since };
}

function publishAccess(owner: string | null, a: AccountAccess): void {
  const answered = a.metered && typeof a.caughtUp?.since === "string" ? a.caughtUp.since : null;
  if (answered !== null && owner !== null) {
    heldCatchUp = { owner, since: answered };
    durableSessionSet(catchUpKey(owner), answered, "lifecycle.banner");
  }
  feed = {
    owner, answer: a, caughtUp: answered !== null ? { since: answered } : catchUpFor(owner), at: Date.now(),
  };
  for (const listener of [...feedListeners]) listener();
}

/** The feed for this owner, or `null` — the stored reference, so a snapshot is stable. */
export function accessFeedFor(owner: string | null): AccessFeed | null {
  return feed !== null && feed.owner === owner ? feed : null;
}

export function onAccessFeed(listener: () => void): () => void {
  feedListeners.add(listener);
  return () => { feedListeners.delete(listener); };
}

/** The catch-up was put away: gone from the feed and from the session, never said twice. */
export function putAwayCatchUp(owner: string | null): void {
  if (owner === null) return;
  heldCatchUp = { owner, since: null };
  durableSessionRemove(catchUpKey(owner), "lifecycle.banner");
  if (feed !== null && feed.owner === owner && feed.caughtUp !== null) {
    feed = { ...feed, caughtUp: null };
    for (const listener of [...feedListeners]) listener();
  }
}

/**
 * A REUSE SWEEP OF THE ACCOUNT, as `GET /auth/session` lists it to a full session minted after it:
 * the sweep's id, when, and the swept session's device kind (`null` when unknown).
 */
export interface ReuseSweep {
  id: string;
  at: string;
  client: string | null;
}

const REUSE_SWEEPS_ACK_PATH = "/auth/reuse-sweeps/ack";

/**
 * THE REUSE FEED — the last session read's sweeps, PER OWNER (the access feed's shape). A sweep this
 * page acknowledged stays out of every later read: an answer already on its way cannot bring it back.
 */
type SessionFacts = { owner:string; sweeps:readonly ReuseSweep[]; factors?: Pick<SessionUser["twofaEnrolled"],"totp"|"webauthn"|"recoveryCodes"|"recoveryCount"> };
let reuseFeed: SessionFacts | null = null;
export function factorsFor(owner:string|null){
 return reuseFeed?.owner===owner?reuseFeed.factors:undefined;
}
const reuseAcknowledged = new Set<string>();
const reuseListeners = new Set<() => void>();

function tellReuseFeed(next: SessionFacts | null): void {
  reuseFeed = next;
  for (const listener of [...reuseListeners]) listener();
}

/** A full answer's sweeps, published for its own account; an answer without the field lists none. */
function publishReuseSweeps(answer: { user?: { accountId?: unknown; twofaEnrolled?:SessionUser["twofaEnrolled"] }; scope?: unknown; reuseSweeps?: unknown } | null): void {
  const owner = answer?.user?.accountId;
  if (answer?.scope !== "full" || typeof owner !== "string" || owner === "") return;
  const enrolled=answer.user?.twofaEnrolled;
  const factors=enrolled?{totp:enrolled.totp,webauthn:enrolled.webauthn,recoveryCodes:enrolled.recoveryCodes,recoveryCount:enrolled.recoveryCount}:undefined;
  tellReuseFeed({ owner, factors, sweeps: reuseSweepLinesOf(answer.reuseSweeps).filter((s) => !reuseAcknowledged.has(s.id)) });
}

function dropReuseSweeps(ids: readonly string[]): void {
  for (const id of ids) reuseAcknowledged.add(id);
  if (reuseFeed !== null) tellReuseFeed({ ...reuseFeed, sweeps: reuseFeed.sweeps.filter((s) => !ids.includes(s.id)) });
}

/** This owner's sweeps, or `null` — the stored array, so a snapshot is stable. */
export function reuseFeedFor(owner: string | null): readonly ReuseSweep[] | null {
  return reuseFeed !== null && reuseFeed.owner === owner ? reuseFeed.sweeps : null;
}

export function onReuseFeed(listener: () => void): () => void {
  reuseListeners.add(listener);
  return () => { reuseListeners.delete(listener); };
}

/** Forget the held verdict and the feed — for a test, and for any act that changes what the account may do. */
export function forgetAccess(): void {
  accessHeld = null;
  feed = null;
  heldCatchUp = null;
  forgetOpenVerdict();
  for (const listener of [...feedListeners]) listener();
}

export const account = {
  /**
   * `DELETE /account` — Art. 17 erasure. The delete page calls it after the factor re-stamps this session. No body: `withRequestGuard` only demands `application/json` of a request that HAS one, and this call's
   * whole payload is the session it is authenticated by.
   */
  /*
   * ON THE CEREMONY LIST, and it was the one real writer the hand-written census missed.
   * `DELETE /account` answers with `clearSessionCookies()` (`packages/api/src/routes/account.ts`),
   * so it empties the whole origin jar — the most destructive cookie write in the product. An
   * erase issued under A whose response lands after B has signed in clears B's session; in the
   * tighter race the DELETE itself authenticates as B, which is an irreversible wrong-account
   * operation rather than a stray sign-out.
   */
  erase: () => api<ErasureResult>("/account", { method: "DELETE" }),
  /**
   * `POST /account/manage-link` — where this account manages its subscription, or `null`.
   *
   * `null` ONLY for a 404, which is this deployment saying it operates no such page: an
   * unmetered or self-hosted install, and the one refusal that is a fact about the server
   * rather than about the caller. Every other status throws, `api()` having already turned an
   * unreachable server into an `ApiError` too — so the decision to show no row for a refusal
   * belongs to the caller (`useManageLink`), where it can be driven, and not to a client that
   * would otherwise report a 500 as "there is nothing here".
   */
  /**
   * `GET /account/access` — the limits the entitlements program states for this account, and
   * its verdict in a word. A refused account reads this route too: its answer names
   * `access: "refused"` and raises the wall through the same sink a 402 does, and
   * `access: "open"` is the one answer a wall lifts on. `metered: false` is a host with no such
   * program, where both answers are "no limit".
   */
  /**
   * `fresh` re-asks; without it the session's one answer is handed back. The default is the
   * SHARED read because the asking is per MOUNT — five surfaces ask this, several of them every
   * time a pane opens, which the plane's logs read as an access read about every twenty seconds
   * for one signed-in account. Pass `fresh` where the verdict GATES something a person is about
   * to be refused (the Mailboxes pane's return to the list, the connect presses) and where a
   * schedule asks on a return (the wall, the account strip). See {@link accessRead}.
   */
  access: (opts?: { fresh?: boolean }) => accessRead(opts?.fresh === true),
  usage: (expectedOwner: string) => api<AccountAccess>("/account/access?aiUsage=1", { expectedOwner }),
  /**
   * `GET /account/export` — the settings document a self-hosted install reads when it joins the
   * mailbox: rules, Screener decisions, senders' standing, the account's own knobs. NO MAIL and NO
   * CREDENTIALS, by the route's own construction. Reachable under the wall, because a door out
   * that is behind the lock is not a door out. Handed back unparsed: the shape belongs to the
   * install that reads it, and narrowing it here would be a second spelling of a document this
   * app never inspects.
   */
  exportSettings: () => api<unknown>("/account/export", { asked: true }),
  /**
   * `POST /account/checkout/confirm` — the person is back from a Checkout; the service asks its
   * program to apply the payment now. NEVER THROWS: any answer but the two states is `null`, and
   * the caller polls access exactly as it did before (an older API answers 404).
   */
  confirmReturn: async (sessionId: string): Promise<"confirmed" | "pending" | null> => {
    try {
      const r = await api<{ state?: unknown }>("/account/checkout/confirm", {
        method: "POST", body: { sessionId },
      });
      return r.state === "confirmed" || r.state === "pending" ? r.state : null;
    } catch {
      return null;
    }
  },
  manageLink: async (opts?: { lang?: "de" | "en" } & PlanHint, expectedOwner?: string): Promise<{ url: string } | null> => {
    try {
      // `lang` is the page's language on the far side; absent, that page reads the browser's. The plan
      // and interval a signup carried from the site pick that page's preselection; members only.
      const { plan, interval } = planHintOf(opts?.plan, opts?.interval);
      const body = {
        ...(opts?.lang === "de" || opts?.lang === "en" ? { lang: opts.lang } : {}),
        ...(plan ? { plan } : {}), ...(interval ? { interval } : {}),
      };
      return await api<{ url: string }>("/account/manage-link", { method: "POST", body, expectedOwner });
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) return null;
      throw err;
    }
  },
  /**
   * `POST /account/manage-link/change` — the subscription page that may change the plan and the
   * storage add-on. Step-up gated: a 403 `step_up_required` is the caller's to answer with the
   * factor and ask once more. `null` only for a 404 (no such page here), as `manageLink`.
   */
  manageLinkChange: async (
    opts?: { lang?: "de" | "en"; addon?: "storage" | "mailbox" }, expectedOwner?: string | null,
  ): Promise<{ url: string } | null> => {
    try {
      const body = {
        ...(opts?.lang === "de" || opts?.lang === "en" ? { lang: opts.lang } : {}),
        ...(opts?.addon ? { addon: opts.addon } : {}),
      };
      return await api<{ url: string }>("/account/manage-link/change", { method: "POST", body, expectedOwner });
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) return null;
      throw err;
    }
  },
  /** `PATCH /account/storage` — put a storage card away, or turn the storage mails off or on. */
  storage: (body: { dismiss: "near" | "full" | "drop" } | { mail: boolean }, expectedOwner?: string | null) =>
    api<unknown>("/account/storage", { method: "PATCH", body, expectedOwner }),
};

/**
 * The spy-pixel blocker's consent write.
 *
 * The blocker's other two surfaces are NOT here on purpose. `GET /img` is never `fetch`ed by
 * this client at all: it is a url the sanitizer puts in an `<img src>`, so the browser issues
 * it as a subresource of the message frame and the host-only session cookie authenticates it
 * — see `app/shell/remote-images.ts`. And the tracker-event feeds are read through the sync
 * engine's own mirror rather than through this client.
 */
export const privacy = {
  /**
   * "Load anyway" for one message. Idempotent-safe server-side (a second call is a no-op), so
   * a retry costs a row update and never a wrong answer.
   *
   * No body, for `account.erase`'s reason: `withRequestGuard` only demands `application/json`
   * of a request that has one, and the whole payload is the message id in the path.
   */
  loadRemote: (messageId: string) =>
    api<{ remoteContent: string }>(`/messages/${encodeURIComponent(messageId)}/load-remote`, {
      method: "POST",
      body: {},
    }),
};

// ── Screener suggestions ─────────────────────────────────────────────────────────────────

/**
 * WHY THE SCREENER HAS A CLIENT HERE AT ALL, WHEN ITS ROWS COME FROM `/sync`. The waiting queue this app renders is
 * DERIVED from the message mirror (`@ohmail/client-engine`'s `screenerSegments`), not from `GET /screener`, and the
 * delta stream carries no suggestion — a suggestion is advice about mail, not a change to it, so nothing puts one in
 * `/sync`. That is the whole reason every waiting row used to show "no suggestion": there was no path by which one
 * could arrive. These two calls are that path, and they are deliberately the only ones. `GET /screener` reads what
 * has already been bought (it spends nothing) and `POST /screener/suggest` buys more, for a sender set the client
 * names explicitly. Neither replaces the mirror as the source of the rows; both are joined onto it by sender address.
 */
export interface ScreenerWireItem {
  id: string;
  messageId: string;
  sender: { name: string | null; address: string };
  subject: string;
  snippet: string;
  receivedAt: string;
  aiSuggestion: {
    decision: "yes" | "no" | "hold"; confidence: number; rationale: string;
    failed?: true;
    /** Which fact ohmail checked decided this — see `screener-suggest.ts#REASON_CODES`. */
    reasonCode?: string;
    /** The brand named for `impersonation`, from ohmail's dictionary — never the sender's words. */
    reasonBrand?: string;
    /** How many unrelated senders carried this subject, for `campaign`. */
    reasonCount?: number;
  } | null;
}

export interface ScreenerWirePage {
  items: ScreenerWireItem[];
  nextCursor: string | null;
  /**
   * What suggesting for THIS PAGE may take — not what is on screen, and no price.
   *
   * The manual All quote can walk these pages to include held senders beyond the local mirror.
   * The user-facing count still comes from a dry run over the exact set about to be posted.
   */
  suggestable: { senders: string[]; maxPerRequest: number };
  /**
   * SENDERS THIS INSTALL HAS DECIDED ON THAT ITS ORGANIZER HAS NOT CARRIED OUT YET. They are ALREADY EXCLUDED from
   * {@link items}, which is what makes this field load-bearing rather than informational: without it the exclusion is
   * a disappearance, and a sender who left the queue on a press a person made yesterday has nothing on screen
   * accounting for them. OPTIONAL, and absent means "none known" — a server deployed before the field, and every
   * install that organizes its own mailboxes. Both want the same thing, which is nothing shown. `state` and `reason`
   * are read structurally rather than switched on: an organizer that starts answering with an outcome this build has
   * never heard of should render the generic sentence, not a raw token.
   */
  pendingDecisions?: Array<{
    subject: string;
    scope: "sender" | "domain";
    decidedAt: string;
    sent: boolean;
    /**
     * `pending` and `sent` are outstanding; `refused` means the organizer answered no and the
     * sender is back in the queue. A decision that was applied, or that expired, is not reported.
     * Optional, because a server deployed before the field sends none.
     */
    state?: "pending" | "sent" | "refused";
    /** The organizer's word for a refusal — `null` outside `refused`, and for one it did not explain. */
    refusedReason?: string | null;
  }>;
}

/**
 * Why one requested sender produced nothing. Mirrors `ScreenerSuggestSkip` on the server.
 *
 * `"withheld"` was a member and is not one now: under the AI-OPEN ruling every held sender is
 * suggestable, so no server can emit it. It is dropped rather than kept-and-never-matched because
 * a mirrored union that carries a value the server cannot send is how a dead UI branch survives a
 * policy change — and this one had copy attached to it that made a promise the product stopped
 * making.
 */
export type ScreenerSkipReason =
  | "not_held" | "out_of_credits" | "over_quote" | "spend_unavailable" | "model_unavailable"
  | "model_declined" | "attempts_exhausted";

export interface ScreenerSuggestWire {
  dryRun: boolean;
  requested: number;
  /** Senders that would be bought. `quotedCredits` is what they COST — never re-derive it. */
  quoted: number;
  /** ABSENT when the server can state no price: then there is no quote and no purchase. */
  quotedCredits?: number;
  quoteGrant?: import("@ohmail/wire").ScreenerQuoteGrant;
  /** Credits actually moved. Lower than the quote when a sender's answer was already bought. */
  charged: number;
  /** Set when the spend gate stopped the run PART-WAY; absent on a run that served everything. */
  stopped?: "out_of_credits" | "over_quote" | "spend_unavailable";
  /** The only stopped items were left for the worker. The next approved chunk can proceed. */
  deferred?: true;
  /**
   * WHAT IS LEFT ON THE ACCOUNT after this request — the server's ledger read, never ours. The one number a person
   * wants after being told what a run cost, and the one this client is categorically not allowed to compute.
   * Subtracting `charged` from a remembered figure is a shadow ledger: wrong after a renewal, a refund, an expiry or
   * a second tab, and wrong in the direction that tells somebody they have credits they do not. Invariant #10 — the
   * side that moves the money is the side that names it. OPTIONAL, and absent means NO ANSWER, never zero: an
   * unmetered deployment has no ledger to read and a courtesy read that failed is not a balance of nothing.
   * `summarize` omits the clause entirely rather than rendering a number it had to invent.
   */
  remainingCredits?: number;
  suggestions: Array<{
    sender: string;
    messageId: string;
    /** `hold` ⇒ the model declined to place this sender; no bulk control may act on it. */
    decision: "yes" | "no" | "hold";
    /**
     * Which pile the model actually named. OPTIONAL because an older server does not send it, and
     * a client that guessed a folder from `decision` alone would be inventing an answer — see
     * `toSuggestion`, which falls back to the two-way reading rather than to a default folder.
     */
    destination?: string;
    /** The model's own "this is junk". Optional for the same deploy-skew reason. */
    spam?: boolean;
    confidence: number;
    rationale: string;
    /** Which fact ohmail checked decided this. Optional for the same deploy-skew reason. */
    reasonCode?: string;
    reasonBrand?: string;
    reasonCount?: number;
  }>;
  skipped: Array<{ sender: string; reason: ScreenerSkipReason }>;
}

export const screener = {
  /** One page of the held queue, with whatever suggestions are already on record. `cost: read`. */
  list: (opts: { limit?: number; cursor?: string } = {}, expectedOwner?: string) => {
    const q = new URLSearchParams();
    if (opts.limit != null) q.set("limit", String(opts.limit));
    if (opts.cursor) q.set("cursor", opts.cursor);
    const qs = q.toString();
    return api<ScreenerWirePage>(`/screener${qs ? `?${qs}` : ""}`, { expectedOwner });
  },

  /**
   * Buy suggestions for an EXPLICIT sender set — or, with `dryRun`, price it and stop.
   *
   * `dryRun` reaches no model, moves no credits and stores nothing, which is what makes it
   * safe to call on every change of the batch size. The real run carries an `Idempotency-Key`
   * so a retry after a lost response replays the answer instead of buying twice; the caller
   * owns the key, because the thing being made idempotent is one press of one button.
   */
  suggest: (
    senders: string[],
    opts: { dryRun?: boolean; idempotencyKey?: string; maxCredits?: number; quoteGrant?: string; automatic?: boolean; maySend?: () => boolean } = {},
    expectedOwner?: string,
  ) =>
    api<ScreenerSuggestWire>(SUGGESTION_PATH, {
      method: "POST",
      expectedOwner,
      maySendSuggestion: opts.maySend,
      // `maxCredits` is the ceiling the CONFIRM carries — the figure this client showed beside the
      // button. Never on a dry run: a price check has nothing to bound. `automatic` rides both: an
      // unpressed batch is priced and bought under the automatic rule.
      body: {
        ...(opts.dryRun
          ? { senders, dryRun: true }
          : { senders, ...(typeof opts.maxCredits === "number" ? { maxCredits: opts.maxCredits } : {}) }),
        ...(!opts.dryRun && opts.quoteGrant !== undefined ? { quoteGrant: opts.quoteGrant } : {}),
        ...(opts.automatic === true ? { automatic: true } : {}),
      },
      ...(opts.idempotencyKey ? { headers: { "Idempotency-Key": opts.idempotencyKey } } : {}),
    }),

  // ── The Junk window (FOLDERS-SPEC.md §16.2) — a LIVE view of the provider's own \Junk. ────
  // Nothing here is mirror data: the server reads the folder itself, bounded (newest 50 per
  // mailbox window), and never writes a mirror row. All three answer 409 `folders_disabled`
  // until "Use folders" is on, so a flag-off client simply never calls them.

  /** One merged newest-first page across the account's junk windows. `cursor` pages older. */
  junkList: (opts: { cursor?: string } = {}) =>
    api<JunkPageWire>(`/screener/junk${opts.cursor ? `?cursor=${encodeURIComponent(opts.cursor)}` : ""}`),

  /**
   * One junk message's body, fetched live and parsed to TEXT — never HTML, never stored.
   * Epoch-bound: `uidValidity` is the row's own, and a folder renumbered since answers 410
   * rather than the body of whatever message now wears the UID.
   */
  junkBody: (mailboxId: string, uid: number, uidValidity: string) =>
    api<{ subject: string; text: string }>(
      `/screener/junk/body?mailboxId=${encodeURIComponent(mailboxId)}&uid=${uid}&uidValidity=${encodeURIComponent(uidValidity)}`,
    ),

  /**
   * "Not junk": the command to move one message out of \Junk back to the inbox. 202 — the press is
   * RECORDED and the organizer makes the move on its next cycle, after which the message re-enters
   * through the NORMAL pipeline. The server opens no mail connection here.
   *
   * `allow: { sender }` is the SECOND verb: the sender's spam-promoting rule off and their allow
   * minted in the SAME transaction as the command, so every later message from them skips the gate
   * and an interruption leaves neither half. Same route, never a parallel one.
   */
  junkRescue: (mailboxId: string, uid: number, uidValidity: string, opts: { allow?: { sender: string; pressedMsAgo?: number } } = {}) =>
    api<JunkRescueWire>("/screener/junk/rescue", {
      method: "POST",
      body: { mailboxId, uid, uidValidity, ...(opts.allow ? { allow: opts.allow } : {}) },
    }),

  /** Clear a "Not junk" the mail server refused: the message stays in Junk. Refused ones only. */
  junkRescueDismiss: (rescueId: string) =>
    api<{ dismissed: true }>(`/screener/junk/rescue/${encodeURIComponent(rescueId)}`, { method: "DELETE" }),

  /**
   * The search-append (§16.2's table): one server-side SEARCH per junk folder behind the same
   * read budget as the list, the newest hits merged. A mailbox that did not answer in time is
   * stated `unreachable` — "Junk could not be searched" — never an empty answer pretending.
   */
  junkSearch: (q: string, cursor?: string) => {
    const query = new URLSearchParams({ q });
    if (cursor !== undefined) query.set("cursor", cursor);
    return api<JunkSearchWire>(`/screener/junk/search?${query}`, { asked: true });
  },

  /** The one-time sweep offer's DRY RUN (§16.1): what still sits in ohmail/Quarantine. */
  junkSweepPreview: () => api<JunkSweepWire>("/screener/junk/sweep"),

  /** The PRESS: records the sweep for the worker to execute; answers the preview it leaves. */
  junkSweepRequest: (confirmation: string) =>
    api<JunkSweepWire>("/screener/junk/sweep", { method: "POST", headers: { "If-Match": `"${confirmation}"` } }),
};

export interface JunkRescueWire {
  /** The command is recorded. Nothing has moved yet — the organizer's next cycle makes the move. */
  status: "queued";
  rescueId: string;
  /** Present only for the second verb: what the allow half did, in the command's own transaction. */
  allowed?: { disabledRuleIds: string[]; createdRuleId: string | null };
}

export interface JunkSearchWire {
  nextCursor?: string | null;
  mailboxes: JunkMailboxWire[];
  items: JunkItemWire[];
  /** Some mailbox matched more than the page carried — the rows are the newest hits only. */
  truncated: boolean;
}

export interface JunkSweepMailboxWire {
  id: string;
  address: string;
  candidates: number;
  hasJunkFolder: boolean;
  pending: boolean;
}

export interface JunkSweepWire {
  mailboxes: JunkSweepMailboxWire[];
  /** Candidates across the mailboxes that CAN move — the offer's number. */
  movable: number;
  pending: boolean;
  confirmationRequired?: boolean;
  confirmation?: string;
  /** Mirror letters held in ohmail/Quarantine, newest first; absent from an older server. */
  held?: { ids: string[]; truncated: boolean };
}

/** One row of the live Junk window — a header fact, never a mirror entity. */
export interface JunkItemWire {
  mailboxId: string;
  uid: number;
  uidValidity: string;
  subject: string;
  from: { name: string | null; address: string };
  date: string | null;
  messageIdHeader: string | null;
  seen: boolean;
  /** Who filed it: our recorded verdict/sweep, or the mail server's own filter. */
  origin: "verdict" | "provider";
  /**
   * A standing "not junk" command on this row: `"queued"` — recorded, waiting for the organizer;
   * `"refused"` — the mail server would not take the move, and a fresh press tries once more.
   * ABSENT means no command — the row leaves the window when the move lands.
   */
  rescue?: "queued" | "refused";
  /** Where "not junk" brings it by the person's own rule for the sender. ABSENT: the inbox. */
  place?: string;
  /** The standing command's id, beside `rescue` — what clearing a refused one names. */
  rescueId?: string;
}

export interface JunkMailboxWire {
  id: string;
  address: string;
  window: "ok" | "no_junk_folder" | "unreachable" | "pending";
  /** This mailbox's cursor was discarded (UIDVALIDITY changed) — its rows are a fresh TOP page. */
  reset?: boolean;
}

export interface JunkPageWire {
  mailboxes: JunkMailboxWire[];
  items: JunkItemWire[];
  nextCursor: string | null;
}

// ── The Trash window — a LIVE, un-mirrored read of the provider's own \Trash ──────────────
// The Trash VIEW's own list is the mirror (`engine.listTrash`): what ohmail deleted, with its
// origin folder and its restore. These two answer the other population — mail deleted in
// another mail client, which the sync never reads. Both are GET; neither writes anything, here
// or on the server (`packages/api/src/trash-window.ts` carries the argument and its own test
// counts the mirror tables around every read). There is no third verb and there is no POST:
// "put it back" has no destination for a message the mirror has never held.

export const trashWindow = {
  /** One merged newest-first page across the account's Trash folders. `cursor` pages older. */
  list: (opts: { cursor?: string } = {}) =>
    api<TrashWindowPageWire>(
      `/trash/window${opts.cursor ? `?cursor=${encodeURIComponent(opts.cursor)}` : ""}`,
    ),

  /**
   * One live row's body, fetched live and parsed to TEXT — never HTML, never stored. Trash
   * holds whatever was deleted, spam included, so it renders on the Junk window's terms.
   * Epoch-bound: `uidValidity` is the row's own, and a folder emptied since answers 410 rather
   * than the body of whatever message now wears the UID.
   */
  body: (mailboxId: string, uid: number, uidValidity: string) =>
    api<{ subject: string; text: string }>(
      `/trash/window/body?mailboxId=${encodeURIComponent(mailboxId)}&uid=${uid}`
        + `&uidValidity=${encodeURIComponent(uidValidity)}`,
    ),
};

/** One row of the live Trash window — a header fact read off the folder, never a mirror entity. */
export interface TrashWindowItemWire {
  mailboxId: string;
  uid: number;
  uidValidity: string;
  subject: string;
  from: { name: string | null; address: string };
  date: string | null;
  messageIdHeader: string | null;
  seen: boolean;
  /**
   * WHO PUT IT THERE. `"ohmail"` — the message matches a mirror row this account deleted here,
   * so the mirrored section already lists it with its deletion time and its restore; the client
   * drops those from the live population rather than showing one message twice. `"provider"` —
   * the person's own delete in another mail client, or the mail server's own filing.
   */
  origin: "ohmail" | "provider";
}

export interface TrashWindowMailboxWire {
  id: string;
  address: string;
  /**
   * This mailbox's own outcome, stated instead of thrown: `"ok"` — the folder was read;
   * `"no_trash_folder"` — it has no native \Trash, so there is nothing to show;
   * `"unreachable"` — the read failed or ran past the server's budget just now. An empty list is
   * never substituted for the last of those.
   */
  window: "ok" | "no_trash_folder" | "unreachable";
  /** This mailbox's cursor was discarded (UIDVALIDITY changed) — its rows are a fresh TOP page. */
  reset?: boolean;
}

export interface TrashWindowPageWire {
  mailboxes: TrashWindowMailboxWire[];
  items: TrashWindowItemWire[];
  nextCursor: string | null;
}

// ── WebAuthn browser glue ────────────────────────────────────────────────────────────────

/**
 * The JSON shapes `@simplewebauthn/server` produces. Declared structurally rather than
 * imported: the webapp must not pull a server package into the browser bundle, and these
 * are the two objects the ceremony passes through untouched.
 */
export interface PublicKeyCredentialCreationOptionsJSON {
  challenge: string;
  rp: { id?: string; name: string };
  user: { id: string; name: string; displayName: string };
  pubKeyCredParams: Array<{ type: "public-key"; alg: number }>;
  timeout?: number;
  excludeCredentials?: Array<{ id: string; type: "public-key"; transports?: string[] }>;
  authenticatorSelection?: Record<string, unknown>;
  attestation?: string;
}

export interface PublicKeyCredentialRequestOptionsJSON {
  challenge: string;
  timeout?: number;
  rpId?: string;
  allowCredentials?: Array<{ id: string; type: "public-key"; transports?: string[] }>;
  userVerification?: string;
}

/** Is a platform passkey even possible here? Drives whether TOTP is offered as the primary. */
export function webauthnAvailable(): boolean {
  return typeof window !== "undefined" && typeof window.PublicKeyCredential === "function";
}

/**
 * `ArrayBuffer`, not `Uint8Array`. The DOM's `BufferSource` is `ArrayBufferView<ArrayBuffer>
 * | ArrayBuffer`, and a bare `Uint8Array` is `Uint8Array<ArrayBufferLike>` — which admits
 * `SharedArrayBuffer` and therefore does not satisfy it under TS 5.7's stricter typed-array
 * generics. Returning the buffer itself is both assignable and what WebAuthn wants anyway.
 */
const b64urlToBytes = (v: string): ArrayBuffer => {
  const pad = v.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(pad + "=".repeat((4 - (pad.length % 4)) % 4));
  const buf = new ArrayBuffer(bin.length);
  const out = new Uint8Array(buf);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return buf;
};

const bytesToB64url = (buf: ArrayBuffer): string => {
  const bytes = new Uint8Array(buf);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

/**
 * Run the CREATE ceremony and return the credential in the JSON shape the server verifies.
 *
 * Hand-rolled rather than `@simplewebauthn/browser`, for one reason: adding a dependency to
 * the client bundle for ~40 lines of base64url conversion is a cost paid on every page load
 * by every user, including the ones who never sign in. The shapes are fixed by the WebAuthn
 * spec and by what `verifyRegistration` reads, and `enrollment-flow.test.ts` already drives
 * the same wire format from a software authenticator.
 */
export async function createPasskey(options: PublicKeyCredentialCreationOptionsJSON): Promise<unknown> {
  const cred = await navigator.credentials.create({
    publicKey: {
      challenge: b64urlToBytes(options.challenge),
      rp: options.rp,
      user: {
        id: b64urlToBytes(options.user.id),
        name: options.user.name,
        displayName: options.user.displayName,
      },
      pubKeyCredParams: options.pubKeyCredParams,
      timeout: options.timeout,
      excludeCredentials: (options.excludeCredentials ?? []).map((c) => ({
        id: b64urlToBytes(c.id), type: "public-key" as const,
        transports: c.transports as AuthenticatorTransport[] | undefined,
      })),
      authenticatorSelection: options.authenticatorSelection as AuthenticatorSelectionCriteria | undefined,
      attestation: options.attestation as AttestationConveyancePreference | undefined,
    },
  }) as PublicKeyCredential | null;
  if (!cred) throw new ApiError(0, "passkey_cancelled", said("passkeyNotCreated", "The passkey was not created. Try again."));
  const response = cred.response as AuthenticatorAttestationResponse;
  return {
    id: cred.id,
    rawId: bytesToB64url(cred.rawId),
    type: cred.type,
    response: {
      clientDataJSON: bytesToB64url(response.clientDataJSON),
      attestationObject: bytesToB64url(response.attestationObject),
    },
    clientExtensionResults: cred.getClientExtensionResults(),
  };
}

/** The GET ceremony — signing in with a passkey already enrolled. */
export async function assertPasskey(options: PublicKeyCredentialRequestOptionsJSON): Promise<unknown> {
  const cred = await navigator.credentials.get({
    publicKey: {
      challenge: b64urlToBytes(options.challenge),
      timeout: options.timeout,
      rpId: options.rpId,
      allowCredentials: (options.allowCredentials ?? []).map((c) => ({
        id: b64urlToBytes(c.id), type: "public-key" as const,
        transports: c.transports as AuthenticatorTransport[] | undefined,
      })),
      userVerification: options.userVerification as UserVerificationRequirement | undefined,
    },
  }) as PublicKeyCredential | null;
  if (!cred) throw new ApiError(0, "passkey_cancelled", said("passkeyDismissed", "The passkey prompt was dismissed."));
  const response = cred.response as AuthenticatorAssertionResponse;
  return {
    id: cred.id,
    rawId: bytesToB64url(cred.rawId),
    type: cred.type,
    response: {
      clientDataJSON: bytesToB64url(response.clientDataJSON),
      authenticatorData: bytesToB64url(response.authenticatorData),
      signature: bytesToB64url(response.signature),
      userHandle: response.userHandle ? bytesToB64url(response.userHandle) : null,
    },
    clientExtensionResults: cred.getClientExtensionResults(),
  };
}

/**
 * Turn any thrown value into the sentence to show.
 *
 * An {@link ApiError} already carries the server's own message — the whole point of the
 * refusal taxonomy — so it is used verbatim. A `NotAllowedError` from the WebAuthn API means
 * the user dismissed the prompt (or it timed out), which is not a failure to apologise for.
 */
/** `session_busy` without importing the class — see {@link messageOf}. */
function isSessionBusy(err: unknown): boolean {
  return err instanceof Error
    && (err as { code?: unknown }).code === "session_busy"
    && typeof err.message === "string" && err.message.length > 0;
}

export function messageOf(err: unknown): string {
  // A refusal the server words in English, said in the reader's language where the catalogue has it.
  if (err instanceof ApiError) return SERVER_REFUSAL_CODES.has(err.code) ? refusalCopy(err) ?? err.message : err.message;
  /**
   * THE ONE REFUSAL THIS CLIENT RAISES THAT IS NOT AN `ApiError`: `SessionBusyError` is thrown when another tab has
   * held the origin-wide session lock past the deadline. Its own message says what happened and what to do — "another
   * tab is finishing a sign-in or sign-out, try that again in a moment" — and every surface renders refusals through
   * this function, which dropped it to its general sentence. That is worse than losing detail.
   * The person is looking at a form that refused for a reason that clears by itself in seconds, and the generic
   * sentence gives them no way to know that; the published note for the lock change promised them this sentence, so
   * the claim was false as well as unhelpful. Matched by CODE rather than by class, because importing the class here
   * would make `api-client` depend on `session-refresh`, which depends on it.
   */
  if (isSessionBusy(err)) return said("sessionBusy", (err as Error).message);
  if (err instanceof DOMException && (err.name === "NotAllowedError" || err.name === "AbortError")) {
    return said("passkeyDismissedHint", "The passkey prompt was dismissed. You can try again, or use an authenticator app instead.");
  }
  if (err instanceof DOMException && err.name === "InvalidStateError") {
    return said("passkeyExists", "This device already has a passkey for this account. Sign in with it instead.");
  }
  return said("somethingWrong", "That did not go through. Try again.");
}

/** The machine code, for the few places the UI branches rather than just displays. */
export function codeOf(err: unknown): string {
  return err instanceof ApiError ? err.code : "unknown";
}
