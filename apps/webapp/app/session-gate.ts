/**
 * The single-origin decision: what does `https://ohmail.app/` serve? A stranger gets the marketing
 * page; a signed-in browser gets the mail client, same URL, no redirect, no flash. A pure function
 * of (cookie, query, armed-or-not, a `fetch`); `middleware.ts` is the only caller and just turns
 * the answer into a rewrite (a pending sign-out's into a redirect to the sign-in page). `tf_session`
 * is an OPAQUE token — nothing at the edge can read it — so presence alone never draws mail: either
 * the network call answers, or (with `firstPageUnasked`, off unless set) the app's empty document is
 * served and the browser's own check decides what it draws. The anonymous path reads a cookie that is not there and returns
 * immediately, so `/` stays a cacheable marketing page; the cost lands only on requests that claim
 * a session.
 */

/**
 * An ordinary anonymous visit serves marketing and a detached window serves sign-in.
 * The resume marker (`tf_resume`, Lax, credential-free) gives either one a way back to its session. THE GATE NEVER ROUTES A FAULT TO A WRITE: with the marker, no
 * token or a CODED 401 means resume (the splash spends the refresh token); a present token the API
 * could not vouch for — timeout, network, 5xx, 429, an uncoded 401 — means `app`, whose own check
 * verifies with backoff before showing the warm mirror. A throttled token-holder is served `app` without
 * a probe with the marker. `?demo=1` is answered before the cookie.
 */
import { cookieFromJar } from "@ohmail/app-logic/storage/cookie-jar";
import { isOwnerShaped } from "@ohmail/app-logic/storage/owner-cookie";
import { isAppLocale, type AppLocale } from "@ohmail/app-logic/text/locale";
import { isDemoBuild, isDemoRequested } from "./demo-mode";

/** The access-token cookie. Set by the API, host-only, `SameSite=Strict`. */
export const SESSION_COOKIE = "tf_session";

/** Written only by middleware after a full session probe. */
export const FIRST_PAGE_LOCALE_HEADER = "x-ohmail-first-page-locale";
export const FIRST_PAGE_OWNER_HEADER = "x-ohmail-first-page-owner";

/**
 * The INTERNAL route the signed-in `/` is rewritten to.
 *
 * Never a URL a human types or a link points at: the browser's address bar says `/`
 * in both states, and `middleware.ts` answers a direct request for this path with a
 * 308 back to `/` so there is exactly ONE public address for the app. It exists at all
 * because Next resolves route groups at build time — `(marketing)/page.tsx` and
 * `(product)/…/page.tsx` cannot both be `/` — and a rewrite is the only way to keep
 * two root layouts (and therefore two disjoint CSS bundles) behind one URL.
 */
export const APP_ROUTE = "/mailbox";

/**
 * The internal rewrite target for a resumable browser. Internal exactly like {@link APP_ROUTE}:
 * middleware 308s a direct request back to `/`, so the product keeps ONE public URL.
 */
export const RESUME_ROUTE = "/resume";

/**
 * The self-host front door — where `/` sends a visitor this gate answered `"marketing"` for, on the self-host
 * build. On an operator's own domain there are no strangers, and our pitch — prices, imprint — has no business
 * on an address we do not own (measured live: a self-hosted `/` served the full landing, pricing included). A
 * REAL public address, so middleware REDIRECTS rather than rewrites: the sign-in screen already gets the
 * credential-page treatment on its own path, and `LoginScreen` finishes with `router.push("/")` — rewritten,
 * the browser is already at `/` and a successful sign-in would leave the user staring at the form they just
 * submitted. 307 and never 308: `/` on a self-host box is the mail client for a signed-in browser, and a
 * permanent redirect cached by the browser would send it to the sign-in screen for ever.
 */
export const DOOR_ROUTE = "/login";

/** The resume marker's cookie name. Must equal `RESUME_COOKIE` in `packages/api/src/cookies.ts`. */
export const RESUME_COOKIE = "tf_resume";

/**
 * Whether a request's cookie header claims a session: the access token or the resume marker, by its exact name
 * (presence only; nothing here can vouch for either). The product document keeps such a page off the browser's
 * language, so Accept-Language never changes an existing account's language before its own preference is read.
 */
export function claimsSession(cookie: string | null | undefined): boolean {
  if (!cookie) return false;
  return cookieFromJar(cookie, SESSION_COOKIE) !== null || cookieFromJar(cookie, RESUME_COOKIE) !== null;
}

/**
 * A SIGN-IN ENDED ON THIS BROWSER SECONDS AGO: the client writes it beside the shared signed-out note
 * (`signed-out-note.ts`), host-only, for the note's 15 s, holding only the reason's word. The refusal
 * emptied the jar, so without it a tab opened next met the landing instead of the sign-in form.
 */
export const SIGNED_OUT_COOKIE = "tf_signed_out";

/** The API path that answers "is this token a live full session?" (`core.ts`). */
export const SESSION_ENDPOINT = "/auth/session";

/**
 * How long the edge waits for the API before giving up. Short on purpose: this runs in front of the
 * first paint of the product's front door, so the budget is what a human tolerates before deciding
 * the site is broken. Deliberately SHORTER than a serverless cold start can be — blowing the budget
 * decides nothing, because a token-holder with the marker is served the app, whose own check runs
 * on the browser's clock with backoff and outwaits the cold start. Raising this instead would hold
 * every signed-in first paint hostage to the slowest case.
 */
export const SESSION_TIMEOUT_MS = 1_500;

/**
 * The shape a `tf_session` value can possibly have — the free half of the amplifier fix. The merge
 * made the front door spend a cross-host `fetch` and two indexed reads on ANY request presenting a
 * cookie, paid before anything can reject it. Every value the API writes comes from
 * `generateToken()` (`randomBytes(n).toString("base64url")`), so a value outside the base64url
 * alphabet or wildly wrong in length has never been a session. The bounds are deliberately LOOSE
 * around today's 43 characters: failing a signed-in user onto the marketing page is the failure the
 * gate exists to prevent, and the gate's guard derives the alphabet and a live sample length from
 * `crypto.ts` rather than trusting this comment. Not a rate limit — `middleware.ts` has the burst cap.
 */
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{20,256}$/;

/** Could this cookie value ever have been issued? Cheap, allocation-free, no network. */
export function looksLikeSessionToken(token: string): boolean {
  return TOKEN_SHAPE.test(token);
}

/**
 * What `/` should render for this request. `sign-out` is not rendered here: `middleware.ts` answers it
 * with a redirect to the sign-in page, which finishes the sign-out behind its form; `door` with the
 * same redirect, where the page says why the sign-in ended.
 */
export type Surface = "marketing" | "app" | "app-unasked" | "demo" | "resume" | "sign-out" | "door";

/**
 * The setting `OHMAIL_FIRST_PAGE_NO_PROBE`, read once by `middleware.ts`: on only when it is exactly `1`. Absent, empty
 * or any other spelling is off, which is today's probe.
 */
export function firstPageUnasked(value: string | undefined): boolean {
  return value === "1";
}

export interface GateInput {
  /** The raw `tf_session` cookie value, or null when the browser sent none. */
  sessionToken: string | null;
  /**
   * Whether the browser sent the RESUME MARKER (`tf_resume`, see `packages/api/src/cookies.ts`).
   *
   * Presence only — it carries no credential and proves nothing. It answers one question the
   * gate could not otherwise ask: "might this browser be able to get a session back?" Without
   * it, an access cookie that expired fifteen minutes ago and a browser that has never seen
   * ohmail are indistinguishable here, and both got the marketing page — which is the bug.
   */
  resumeMarker?: boolean;
  /** The request's query string — `?demo=1` and friends. */
  search: string | URLSearchParams;
  /**
   * The API origin this deployment proxies to (`TF_API_ORIGIN`), or null when the
   * topology is not armed. Unarmed ⇒ there is nothing that can validate a token, so
   * no cookie can ever produce the app — which is what keeps a pre-DNS deployment
   * honest instead of optimistic.
   */
  apiOrigin: string | null;
  /** The process environment, for `NEXT_PUBLIC_DEMO`. */
  env?: Record<string, string | undefined>;
  /**
   * The edge's burst cap tripped for this client (`middleware.ts`). A token-holder is then served
   * the app WITHOUT a probe — the shell verifies — and never the splash: a refresh is a write, and
   * being fast is not a reason to spend a rotation.
   */
  throttled?: boolean;
  /**
   * `tf_owner` says `signed_out_pending`: this browser asked to sign out and the server never
   * confirmed it. Such a browser is sent to the sign-in page, which finishes the sign-out at the
   * door behind its form; it is never served the app (every request refused there) and never
   * resumed (the person said no).
   */
  signOutPending?: boolean;
  /**
   * {@link firstPageUnasked}: a shape-valid token WITH the resume marker is answered `app-unasked` without a probe. The
   * page then draws nothing of a mailbox until the browser's own check has answered (`EngineProvider`, `drawMail`).
   */
  firstPageUnasked?: boolean;
  /** {@link SIGNED_OUT_COOKIE} is in the jar: a jar with no session is sent to the sign-in page (`door`). */
  signedOutJustNow?: boolean;
  /**
   * `tf_owner` names an account (shaped, not `signed_out_pending`): this browser WAS signed in. The
   * landing reads the same cookie and offers "Open ohmail" (a link to `/`) instead of "Sign in", so a
   * jar that kept the marker but lost every way back in — no usable access cookie and no resume
   * marker — must not be answered with the landing: its one button leads here again, for ever
   * (measured on ohmail.app, 16 Dec). Such a jar is sent to the sign-in page (`door`), and
   * `middleware.ts` expires the marker on that answer so the next visit to `/` is a plain landing.
   */
  accountMarker?: boolean;
  /** Injectable so the tests can assert the ZERO-fetch branches by counting calls. */
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/**
 * The `GET /auth/session` body this gate is willing to act on.
 *
 * `userId`, NOT `id` — `SessionUser` in `packages/services/src/auth/types.ts` is the
 * source of truth, and the first cut of this file guessed `id`. Every unit test passed,
 * because the tests fed the shape the code expected; production then answered the real
 * shape, `user.id` was `undefined`, and a live full session rendered the marketing page.
 * The gate's guard now derives the field name FROM `types.ts` so the two cannot
 * drift again — the same discipline the rewrite guard uses for `REFRESH_PATH`.
 */
interface SessionBody {
  locale?: unknown;
  scope?: unknown;
  user?: { userId?: unknown; accountId?: unknown } | null;
}

/**
 * Decide what `/` serves before any app content is drawn.
 */
export async function resolveSurface(input: GateInput): Promise<Surface> {
  const answer = await resolveFirstPage(input);
  return typeof answer === "string" ? answer : "app";
}

export type FirstPageSession = { account: string; locale?: AppLocale };
export type FirstPageAnswer = Surface | FirstPageSession;

export async function resolveFirstPage(input: GateInput): Promise<FirstPageAnswer> {
  const env = input.env ?? {};

  // 1. The demo wins over everything and costs nothing. Before the cookie, before the
  //    network — a signed-in user asking for the demo gets the demo.
  if (isDemoBuild(env) || isDemoRequested(input.search)) return "demo";

  const search = new URLSearchParams(input.search);
  const kind = search.get("window") ?? "";
  const windowOwner = search.get("windowOwner") ?? "";
  const anonymous: Surface = ["mail", "cal", "reader", "compose"].includes(kind) && isOwnerShaped(windowOwner)
    ? "door" : "marketing";

  // 2. No usable access cookie. Two very different situations, and conflating them is
  //    exactly the production defect: a stranger, versus a signed-in customer whose
  //    fifteen-minute access cookie lapsed while a ninety-day refresh token sits in the jar.
  //    The marker tells them apart, and neither branch costs a fetch.
  //
  //    `SameSite=Strict` makes this matter a second way: a LIVE session arriving by a
  //    cross-site link sends no `tf_session` at all, so it lands here too. The marker is
  //    `Lax`, so it arrives, and such a visitor resumes instead of being shown marketing.
  const token = input.sessionToken?.trim();
  const resumable = input.resumeMarker === true && input.apiOrigin !== null;
  // A jar with no way back in: the sign-in page for a browser that just signed out or that still
  // names an account (see `accountMarker`), the landing for a stranger.
  const lapsed = (): Surface =>
    (input.signedOutJustNow === true || input.accountMarker === true) && input.apiOrigin !== null ? "door" : anonymous;
  const noSession = (): Surface => resumable ? "resume" : lapsed();

  // 2a. A SIGN-OUT THIS BROWSER ASKED FOR AND THE SERVER NEVER CONFIRMED: the sign-in page finishes
  //     it. Before the probe and the throttle, because the answer does not depend on the session.
  if (input.signOutPending === true && input.apiOrigin !== null && (token || input.resumeMarker === true)) {
    return "sign-out";
  }
  if (!token) return noSession();

  // 2b. A value no `generateToken()` could ever have produced is not worth a network
  //     round trip — see TOKEN_SHAPE. Free, and it runs before the API is consulted.
  //     A garbage token with a valid marker still gets to try: the token is what is
  //     malformed, and the refresh path does not use it.
  if (!looksLikeSessionToken(token)) return noSession();

  // 3. A cookie on a deployment with no API behind it proves nothing. Answering "app"
  //    on presence alone is the one shortcut this file refuses to take.
  if (!input.apiOrigin) return anonymous;

  // 3a. The first page the edge does not ask about: the setting, a token that could be one, and the marker. The token
  //     goes nowhere; the document answered draws nothing until the browser's check has spoken.
  if (input.firstPageUnasked === true && resumable) return "app-unasked";

  // 3b. Throttled: no probe, and never the splash. Only a token-holder reaches this line.
  if (input.throttled === true) return resumable ? "app" : anonymous;

  const fetchImpl = input.fetchImpl ?? fetch;
  const timeoutMs = input.timeoutMs ?? SESSION_TIMEOUT_MS;

  let response: Response;
  try {
    response = await fetchImpl(`${input.apiOrigin}${SESSION_ENDPOINT}`, {
      method: "GET",
      // BEARER, not the cookie. The token value is identical, but a bearer request is
      // host-independent: it does not depend on the API host being on
      // `TF_COOKIE_HOSTS`, it carries no `Origin`, and it is byte-for-byte the shape a
      // native client sends — the one auth path that is true on every surface.
      headers: { authorization: `Bearer ${token}`, accept: "application/json" },
      // A session read must never be answered from a cache: the whole question is
      // whether this token is live RIGHT NOW.
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    // Timeout, DNS, TLS, an aborted edge invocation: the API did not ANSWER, so nothing about the
    // session was learned. The shell asks again on the browser's own clock and keeps the warm
    // mirror behind its check; the splash would spend a rotation the jar did not need and, while the API stays
    // busy, loop into a sign-in card over a live session. Without the marker there is no
    // standing to assume a session, which also keeps this branch worthless to a cookie sprayer.
    return resumable ? "app" : anonymous;
  }

  // A CODED 401 is the API saying this access token is dead — with the marker, the refresh token
  // may well be alive, which is every signed-in user fifteen minutes after their last page. An
  // uncoded 401 is a platform in front of the API, a 5xx or a 429 is a fault: no answer about the
  // session, so the app (see the catch). Other refusals (400, 403, 404) are answers a refresh does
  // not fix, and land on the landing.
  if (response.status === 401) {
    // The API refused the token BY NAME and nothing in the jar can renew it: no session here any
    // more. An uncoded 401 learned nothing about the session, and keeps today's answer.
    if (!resumable) return (await codedRefusal(response)) ? lapsed() : anonymous;
    return (await codedRefusal(response)) ? "resume" : "app";
  }
  if ((response.status >= 500 || response.status === 429) && resumable) return "app";
  if (response.status !== 200) return anonymous;

  let body: SessionBody;
  try {
    body = (await response.json()) as SessionBody;
  } catch {
    return anonymous;
  }

  // `=== "full"` and not `!== "enrollment"`: an unrecognised or absent scope must fail
  // toward the landing, or a future third scope becomes a silent promotion to the app.
  //
  // An ENROLLMENT session must never be routed to resume either: refreshing it would not
  // make it full, and mid-onboarding belongs on `/join`, not in a resume loop.
  if (body?.scope !== "full") return anonymous;
  if (typeof body?.user?.userId !== "string") return anonymous;
  const account = body.user.accountId;
  if (typeof account !== "string" || !isOwnerShaped(account)) return "app";
  const locale = body.locale;
  return isAppLocale(locale) ? { account, locale } : { account };
}

/** Did this 401 come from OUR envelope (`{error: {code}}`) rather than from a platform? */
async function codedRefusal(res: Response): Promise<boolean> {
  try {
    const body = (await res.json()) as { error?: { code?: unknown } } | null;
    return typeof body?.error?.code === "string";
  } catch {
    return false;
  }
}
