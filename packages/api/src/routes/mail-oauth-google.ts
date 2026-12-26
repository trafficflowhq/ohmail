import { randomBytes } from "node:crypto";
import {
  buildGoogleMailAuthorizeUrl, classifyGoogleConsentFailure, exchangeGoogleMailCode, googleAddressFromIdToken,
  grantsGoogleMail, oauthState, pkcePair, GMAIL_OAUTH_PRESET, OAuthConfigError, OAuthExchangeFailedError,
  OAuthProviderUnavailableError, silentLogger, type FetchLike,
} from "@trafficflow/core";
import {
  consumeOAuthCeremony, createOAuthCeremony, googleMailSignInsUsed, googleMailSeatsTakenLocked,
  oauthCeremonySpentBy, pruneOAuthCeremonies, recordGoogleMailSignIn,
} from "@trafficflow/db/cloud";
import { mailboxes, mailboxCredentials, type AccessVerdict, type Tx } from "@trafficflow/db";
import { and, eq, ne, sql } from "drizzle-orm";
import { ServiceError, StartedForAnother, throttleKeysFor, withAccountTx } from "@trafficflow/services/mail";
import { noteConnectAttempt } from "../connect-attempt-note.js";
import { serviceContext } from "../context.js";
import type { ApiDeps } from "../deps.js";
import { makeImapProbe } from "../imap-probe.js";
import { jsonResponse } from "../responses.js";
import type { Route } from "../router.js";
import { appOrigin, bounceUrl, safeReturnPath, seeOther } from "./mailbox-oauth.js";
import { accessPortOf, mailbox, readBody } from "./shared.js";

/**
 * GMAIL AND GOOGLE WORKSPACE BY "SIGN IN WITH GOOGLE" — the Microsoft door's three steps
 * (`mailbox-oauth.ts` states why there are three: the Strict session cookie is withheld on Google's
 * cross-site redirect back), with Google's client. `start` binds a PKCE ceremony to the session's
 * account; the callback is a session-less bounce to the app origin from config; `complete` consumes
 * the ceremony once, asserts the session's account is the ceremony's BEFORE asking Google, exchanges
 * the code, takes the address from Google's verified `email` claim, probes, then stores. Hosted only:
 * the managed host arms it (`deps.googleMail`). Nothing logs a code, `state` or token.
 */

export const GOOGLE_MAIL_PROVIDER = "google";

const STATE = /^[A-Za-z0-9_-]{43}$/;
/** Google's codes are short; the cap is a bound on a URL value, not the security control. */
const CODE = /^[A-Za-z0-9._~/-]{1,2048}$/;
const ERROR_MAX = 128;
const RECONNECT_HINT = "ohmail_google_reconnect";

const tokenFetch = (deps: ApiDeps): FetchLike => deps.oauthFetch ?? (globalThis.fetch as unknown as FetchLike);

const unconfigured = (): ServiceError => new ServiceError(
  "oauth_unconfigured", 503, "Signing in with Google is not available on this deployment yet.", { gap: "not_configured" },
);

const invalidState = (): ServiceError => new ServiceError(
  "oauth_state_invalid", 400, "That Google sign-in link is no longer valid. Start again from Settings.", { reason: "state_invalid" },
);

/**
 * The session's own account presents a state it already spent: a reloaded page or a restored tab. Said as that,
 * calmly, under the same code and status as an unknown state. That it was spent says nothing of how it ended, so
 * `connected` is how the mailbox it was for stands now.
 */
const spentState = (connected: boolean): ServiceError => new ServiceError(
  "oauth_state_invalid", 400,
  connected
    ? "That Google sign-in was already used. The mailbox is connected."
    : "That Google sign-in was already used. If the mailbox still needs it, start again from Settings.",
  { reason: connected ? "state_spent_connected" : "state_spent" },
);

/**
 * WHO MAY SPEND A SEAT. Google lets a project that is not verified for Gmail's scope be granted by
 * a fixed number of Google users over its whole life (`deps.googleMail.seatCap`, set by the managed
 * host alone), so on a host with an entitlements program the sign-in is for paid accounts: the
 * access verdict's own lifecycle, the one every plan surface reads. Paid is `active`, or a later
 * state of an account that has paid (`formerlyPaid`); a trial, or a verdict without a lifecycle, is
 * not. A host with no program (a self-hosted server, an unmetered one) has nobody to refuse: its
 * operator's own Google project is the only limit.
 */
// This reads the same billing state the storage mails use.
const paidForGoogleSeats = (v: AccessVerdict): boolean =>
  v.ok && v.lifecycle !== undefined && v.lifecycle.state !== "trialing"
  && (v.lifecycle.state === "active" || v.lifecycle.formerlyPaid);

/** `true` where nothing is metered; otherwise the program's answer for this account. */
async function mayStartGoogleMail(deps: ApiDeps, accountId: string): Promise<boolean> {
  const composition = deps.services?.entitlementsPort;
  if (composition === undefined) return deps.googleMail?.seatCap === undefined;
  if (composition === "unmetered") return true;
  const port = accessPortOf(deps);
  if (port === undefined) return false;
  return paidForGoogleSeats(await port.access(accountId));
}

const mailboxGone = (): ServiceError => new ServiceError(
  "validation_failed", 409,
  "The mailbox this Google sign-in was for is no longer connected, so nothing was changed.", { reason: "mailbox_gone" },
);

const sessionChanged = (): ServiceError => new ServiceError(
  "validation_failed", 409,
  "You signed in to ohmail again after starting this Google sign-in, so nothing was changed. Start it again.",
  { reason: "session_changed" },
);

/** The mailbox a sign-in was started for, while it is still connected. */
async function boundMailbox(deps: ApiDeps, accountId: string, id: string): Promise<{ address: string; status: string } | null> {
  const [m] = await (deps.db as unknown as Tx).select({ address: mailboxes.address, status: mailboxes.status }).from(mailboxes)
    .where(and(eq(mailboxes.id, id), eq(mailboxes.accountId, accountId), ne(mailboxes.status, "disabled"))).limit(1);
  return m ?? null;
}

/** What a state that cannot be spent is answered. A read that fails is the answer it refines: the invalid link. */
async function unspendable(deps: ApiDeps, accountId: string, state: string): Promise<ServiceError> {
  try {
    const own = await oauthCeremonySpentBy(deps.db, { state, accountId, provider: GOOGLE_MAIL_PROVIDER });
    if (own === null) return invalidState();
    if (own.mailboxId === null) return spentState(false);
    const m = await boundMailbox(deps, accountId, own.mailboxId);
    return m === null ? mailboxGone() : spentState(m.status === "connected");
  } catch {
    return invalidState();
  }
}

/**
 * THE ADDRESS, KEYED, BESIDE THE MAILBOX'S ID, in the return path the ceremony keeps: the previous release's finish
 * reads it there and refuses another address by it. This release's finish goes by the id and takes it off again.
 */
function returnToWithReconnectHint(returnTo: string | null, address: string, deps: ApiDeps): string {
  const path = returnTo ?? "/";
  const key = throttleKeysFor(deps.keyProvider).address(address.trim().toLowerCase());
  return `${path}?${RECONNECT_HINT}=${key}`;
}

function withoutReconnectHint(returnTo: string | null): string | null {
  if (returnTo === null) return null;
  const url = new URL(returnTo, "https://ohmail.invalid");
  url.searchParams.delete(RECONNECT_HINT);
  return `${url.pathname}${url.search}`;
}

const sameAddress = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

const paidPlanRequired = (billingConfigured: boolean): ServiceError => new ServiceError(
  "payment_required", 402,
  billingConfigured
    ? "Signing in with Google is available on paid plans. Connect Gmail with an App Password, or upgrade."
    : "Signing in with Google is unavailable on this server. Connect Gmail with an App Password or ask the administrator.",
  { reason: "paid_plan_required" },
);

const seatsFull = (): ServiceError => new ServiceError(
  "unavailable", 409,
  "Signing in with Google is not available for new Gmail addresses right now. Connect Gmail with an App Password.",
  { reason: "google_seats_full" },
);

/** Has this account already signed in with Google at this address? Then nothing new is spent. */
async function ownGoogleMailbox(deps: ApiDeps, accountId: string, address: string): Promise<boolean> {
  const rows = await (deps.db as unknown as Tx).select({ one: sql<number>`1` }).from(mailboxes).where(and(
    eq(mailboxes.accountId, accountId),
    eq(mailboxes.provider, "gmail"), eq(mailboxes.authKind, "oauth"),
    sql`lower(${mailboxes.address}) = lower(${address})`,
  )).innerJoin(mailboxCredentials, and(
    eq(mailboxCredentials.mailboxId, mailboxes.id), eq(mailboxCredentials.transport, "imap"),
  )).limit(1);
  return rows.length > 0;
}

/** Is every seat taken? Never on a host that set no cap. */
async function seatsTaken(deps: ApiDeps): Promise<boolean> {
  const cap = deps.googleMail?.seatCap;
  if (cap === undefined) return false;
  return (await googleMailSignInsUsed(deps.db as unknown as Tx, deps.keyProvider)) >= cap;
}

/**
 * What the provider screen draws: `open`, `paid_plan` (shown, greyed, with the way to upgrade),
 * `admin_required` (shown, greyed, with the administrator route) or
 * `full` (not shown). A read fault answers `open`: the start asks again and refuses on its own.
 */
async function signInGate(deps: ApiDeps, accountId: string): Promise<"open" | "paid_plan" | "admin_required" | "full"> {
  try {
    if (await seatsTaken(deps)) return "full";
    if (deps.googleMail?.seatCap !== undefined && deps.services?.entitlementsPort === undefined) return "admin_required";
    return (await mayStartGoogleMail(deps, accountId)) ? "open" : "paid_plan";
  } catch (err) {
    (deps.logger ?? silentLogger).warn?.("google_mail_gate_read_failed", { err });
    return "open";
  }
}

export const googleMailOAuthRoutes: Route[] = [
  {
    /** Is the Google door armed. Behind a session: config state is nobody else's business. */
    method: "GET",
    pattern: "/mail/oauth/google/availability",
    relay: false,
    cost: "read",
    handler: async (req, deps) => {
      const available = deps.googleMail?.onboarding === true;
      if (!available) return jsonResponse({ available, gate: "open" }, { status: 200 });
      const ctx = serviceContext(deps, req);
      return jsonResponse({ available, gate: await signInGate(deps, ctx.accountId) }, { status: 200 });
    },
  },
  {
    method: "POST",
    pattern: "/mail/oauth/google/start",
    relay: false,
    /** `work`, the Microsoft start's class and reason: it ends in a stored credential and a full sync. */
    cost: "work",
    replay: "ephemeral",
    handler: async (req, deps) => {
      try {
        const client = deps.googleMail;
        if (!client?.onboarding) throw unconfigured();
        const ctx = serviceContext(deps, req);
        const body = await readBody<{ mailboxId?: unknown; returnTo?: unknown }>(req).catch(() => ({} as { mailboxId?: unknown; returnTo?: unknown }));
        // A reconnect's hint, after the ownership read (a cross-account id is a 404, never an oracle).
        const bound = typeof body.mailboxId === "string" && body.mailboxId.length > 0
          ? await mailbox(deps).get(ctx, body.mailboxId) : null;
        const loginHint = bound?.address;
        // A new Gmail sign-in spends a seat; signing in again where this account already did spends none.
        const again = loginHint !== undefined && await ownGoogleMailbox(deps, ctx.accountId, loginHint);
        if (!again) {
          if (!(await mayStartGoogleMail(deps, ctx.accountId))) {
            throw paidPlanRequired(deps.services?.entitlementsPort !== undefined);
          }
        }
        const state = oauthState(randomBytes);
        const pkce = pkcePair(randomBytes);
        const sealed = await deps.keyProvider.encrypt(pkce.verifier);
        const returnTo = safeReturnPath(body.returnTo, appOrigin(deps));
        // Through the erasure fence, as the Microsoft start: sealed ceremony state never lands on an erased account.
        await withAccountTx(ctx, async (tx) => {
          if (!again && await googleMailSeatsTakenLocked(tx as unknown as Tx, client.seatCap, deps.keyProvider)) throw seatsFull();
          await createOAuthCeremony(tx as unknown as Tx, {
            state,
            accountId: ctx.accountId,
            provider: GOOGLE_MAIL_PROVIDER,
            codeVerifierEnc: sealed.ciphertext,
            codeVerifierKeyVersion: sealed.keyVersion,
            returnTo: loginHint === undefined ? returnTo : returnToWithReconnectHint(returnTo, loginHint, deps),
            mailboxId: bound?.id ?? null,
            sessionId: ctx.sessionId,
            now: deps.now(),
          });
        });
        await pruneOAuthCeremonies(deps.db, { now: deps.now() }).catch((err: unknown) => {
          (deps.logger ?? silentLogger).warn?.("oauth_ceremony_prune_failed", { err });
        });
        const authorizeUrl = buildGoogleMailAuthorizeUrl({
          clientId: client.clientId,
          redirectUri: client.redirectUri,
          state,
          codeChallenge: pkce.challenge,
          ...(loginHint ? { loginHint } : {}),
        });
        await noteConnectAttempt(deps, { door: "oauth_start" });
        return jsonResponse({ authorizeUrl, state }, { status: 201, headers: { "Cache-Control": "no-store" } });
      } catch (err) {
        await noteConnectAttempt(deps, { door: "oauth_start", error: err });
        throw err;
      }
    },
  },
  {
    /** The bounce. No session, no database: shape checks, then a 303 to the app origin from config. */
    method: "GET",
    pattern: "/mail/oauth/google/callback",
    relay: false,
    cost: "unauthenticated",
    options: { public: true, raw: true },
    handler: async (req, deps) => {
      const url = new URL(req.url);
      const state = url.searchParams.get("state") ?? "";
      const code = url.searchParams.get("code") ?? "";
      const error = url.searchParams.get("error");
      // Which start it answers, where Google said so: the app knows by it whose form to open again.
      const whose = STATE.test(state) ? { state } : {};
      if (error !== null) {
        const reason = error.length > ERROR_MAX ? "consent_failed" : classifyGoogleConsentFailure(error);
        return seeOther(bounceUrl(deps, { oauth: "error", reason, provider: "google", ...whose }));
      }
      if (!STATE.test(state) || !CODE.test(code)) {
        return seeOther(bounceUrl(deps, { oauth: "error", reason: "state_invalid", provider: "google", ...whose }));
      }
      return seeOther(bounceUrl(deps, { oauth: "pending", state, code, provider: "google" }));
    },
  },
  {
    method: "POST",
    pattern: "/mail/oauth/google/complete",
    relay: false,
    cost: "work",
    replay: "guarded",
    handler: async (req, deps) => {
      try {
        const ctx = serviceContext(deps, req);
        const body = await readBody<{ state?: unknown; code?: unknown }>(req);
        const state = typeof body.state === "string" ? body.state : "";
        const code = typeof body.code === "string" ? body.code : "";
        if (!STATE.test(state) || !CODE.test(code)) {
          throw new ServiceError("validation_failed", 400, "state and code are required", { reason: "state_invalid" });
        }

        // (1) Single use, first. An unknown and a spent state are one answer, but for the account that spent it.
        const spent = await consumeOAuthCeremony(deps.db, { state, now: deps.now() });
        if (spent.outcome === "unknown") throw await unspendable(deps, ctx.accountId, state);
        if (spent.outcome === "expired") {
          throw new ServiceError("oauth_state_expired", 400, "That took too long to complete. Start again from Settings.", { reason: "state_expired" });
        }
        const row = spent.row;
        // A Microsoft ceremony's state is no Google sign-in: burnt, and refused as unknown.
        if (row.provider !== GOOGLE_MAIL_PROVIDER) throw invalidState();

        // (2) The session's account is the ceremony's account, before anything reaches Google.
        if (row.accountId !== ctx.accountId) {
          throw new ServiceError("forbidden", 403, "That Google sign-in was started by a different account.", { reason: "account_mismatch" });
        }
        // (2b) And by the session that started it, for the mailbox it was started for: a consent outlives neither.
        // Both are asked once more under the write's own locks.
        if (row.sessionId === null || row.sessionId !== ctx.sessionId) throw sessionChanged();
        const bound = row.mailboxId === null ? null : await boundMailbox(deps, ctx.accountId, row.mailboxId);
        if (row.mailboxId !== null && bound === null) throw mailboxGone();
        const client = deps.googleMail;
        if (!client) throw unconfigured();
        // The plan again, before Google is asked: a ceremony started on a plan that has since lapsed, or
        // one minted around the start's check, spends nothing. Signing in again is decided below, by address.
        const paid = await mayStartGoogleMail(deps, ctx.accountId);
        const verifier = await deps.keyProvider.decrypt(row.codeVerifierEnc, row.codeVerifierKeyVersion);

        // (3) The exchange: client id + secret + verifier + the exact redirect.
        let tokens;
        try {
          tokens = await exchangeGoogleMailCode({
            code, codeVerifier: verifier, redirectUri: client.redirectUri,
            clientId: client.clientId, clientSecret: client.clientSecret, fetch: tokenFetch(deps),
          }, () => deps.now().getTime());
        } catch (err) {
          if (err instanceof OAuthProviderUnavailableError) {
            throw new ServiceError("upstream_unavailable", 503, "Google could not be reached. Try connecting again in a moment.", { reason: "provider_unavailable" }, true);
          }
          if (err instanceof OAuthConfigError) throw unconfigured();
          if (err instanceof OAuthExchangeFailedError) {
            // The OAuth2 word and the status only: never the description, the code or the state.
            (deps.logger ?? silentLogger).warn?.("oauth_exchange_failed", { oauthError: err.oauthError, httpStatus: err.httpStatus });
            throw new ServiceError(
              "oauth_exchange_failed", 502,
              err.oauthError === "invalid_client"
                ? "This deployment's Google credentials were rejected. An operator has to fix the registration."
                : "That Google sign-in could not be completed. Start again from Settings.",
              { reason: "exchange_failed" },
            );
          }
          throw err;
        }

        // (4) The address is Google's verified one. The person never types it.
        const address = googleAddressFromIdToken(tokens.idToken);
        if (!address) {
          throw new ServiceError("oauth_no_address", 502,
            "Google did not say which Gmail address was signed in, so nothing was saved.", { reason: "no_address" });
        }

        // Google has now spent its lifetime grant. Record it before any plan, cap, probe or token
        // refusal. The lock and the pre-insert count make the last free seat a single winner.
        const seat = await withAccountTx(ctx, async (tx) => recordGoogleMailSignIn(
          tx as unknown as Tx, ctx.accountId, address, deps.now(), client.seatCap, deps.keyProvider,
        ));

        if (bound !== null && !sameAddress(bound.address, address)) {
          throw new ServiceError(
            "validation_failed", 409,
            "Google returned a different address from the mailbox you chose. Start again and choose that mailbox.",
            { reason: "oauth_address_mismatch" },
          );
        }

        // (5) Gmail itself must be granted: Google's consent lets a person untick it.
        if (!grantsGoogleMail(tokens.scope)) {
          throw new ServiceError("oauth_exchange_failed", 400,
            "ohmail needs the permission to read, send and organise your Gmail. Sign in again and keep that box ticked.",
            { reason: "missing_permissions" });
        }
        if (!tokens.refreshToken) {
          throw new ServiceError("oauth_no_refresh_token", 502,
            "Google did not grant lasting access, so this mailbox cannot be kept in sync. Sign in again.",
            { reason: "no_refresh_token" });
        }

        // (5b) The seat. This address signed in here before: nothing new is spent, and existing
        // connections keep working at the cap. A new one needs a paid plan and a free seat.
        if (!(await ownGoogleMailbox(deps, ctx.accountId, address))) {
          if (!paid) throw paidPlanRequired(deps.services?.entitlementsPort !== undefined);
          if (seat.full) throw seatsFull();
        }

        // (6) Probe, then store: the service owns the order.
        const result = await mailbox(deps).connectOAuth(ctx, {
          provider: GMAIL_OAUTH_PRESET.provider,
          address,
          oauth: {
            provider: GOOGLE_MAIL_PROVIDER,
            tenant: "",
            refreshToken: tokens.refreshToken,
            accessToken: tokens.accessToken,
            imap: GMAIL_OAUTH_PRESET.imap,
            smtp: GMAIL_OAUTH_PRESET.smtp,
          },
        }, { probe: makeImapProbe(deps), startedFor: { mailboxId: row.mailboxId } }).catch((err: unknown) => {
          throw err instanceof StartedForAnother ? mailboxGone() : err;
        });

        await noteConnectAttempt(deps, { door: "oauth_complete" });
        return jsonResponse(
          { mailbox: result.mailbox, created: result.created, returnTo: withoutReconnectHint(row.returnTo) },
          { status: result.created ? 201 : 200 },
        );
      } catch (err) {
        await noteConnectAttempt(deps, { door: "oauth_complete", error: err });
        throw err;
      }
    },
  },
];
