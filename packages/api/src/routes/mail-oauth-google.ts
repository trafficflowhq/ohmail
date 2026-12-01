import { randomBytes } from "node:crypto";
import {
  buildGoogleMailAuthorizeUrl, classifyGoogleConsentFailure, exchangeGoogleMailCode, googleAddressFromIdToken,
  grantsGoogleMail, oauthState, pkcePair, GMAIL_OAUTH_PRESET, OAuthConfigError, OAuthExchangeFailedError,
  OAuthProviderUnavailableError, silentLogger, type FetchLike,
} from "@trafficflow/core";
import { consumeOAuthCeremony, createOAuthCeremony, oauthCeremonySpentBy, pruneOAuthCeremonies } from "@trafficflow/db/cloud";
import type { Tx } from "@trafficflow/db";
import { ServiceError, withAccountTx } from "@trafficflow/services/mail";
import { noteConnectAttempt } from "../connect-attempt-note.js";
import { serviceContext } from "../context.js";
import type { ApiDeps } from "../deps.js";
import { makeImapProbe } from "../imap-probe.js";
import { jsonResponse } from "../responses.js";
import type { Route } from "../router.js";
import { appOrigin, bounceUrl, safeReturnPath, seeOther } from "./mailbox-oauth.js";
import { mailbox, readBody } from "./shared.js";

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

const tokenFetch = (deps: ApiDeps): FetchLike => deps.oauthFetch ?? (globalThis.fetch as unknown as FetchLike);

const unconfigured = (): ServiceError => new ServiceError(
  "oauth_unconfigured", 503, "Signing in with Google is not available on this deployment yet.", { gap: "not_configured" },
);

const invalidState = (): ServiceError => new ServiceError(
  "oauth_state_invalid", 400, "That Google sign-in link is no longer valid. Start again from Settings.", { reason: "state_invalid" },
);

/**
 * The session's own account presents a state it already spent: a reloaded page or a restored tab, after a sign-in
 * that was finished. Said as that, calmly, under the same code and status as an unknown state: nothing is wrong
 * with the mailbox, and nothing is to be done but look at the list.
 */
const spentState = (): ServiceError => new ServiceError(
  "oauth_state_invalid", 400,
  "That Google sign-in was already used. If the mailbox is in your list, it is connected. If it is not, start again from Settings.",
  { reason: "state_spent" },
);

export const googleMailOAuthRoutes: Route[] = [
  {
    /** Is the Google door armed. Behind a session: config state is nobody else's business. */
    method: "GET",
    pattern: "/mail/oauth/google/availability",
    relay: false,
    cost: "read",
    handler: async (_req, deps) => jsonResponse({ available: deps.googleMail?.onboarding === true }, { status: 200 }),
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
        let loginHint: string | undefined;
        if (typeof body.mailboxId === "string" && body.mailboxId.length > 0) {
          loginHint = (await mailbox(deps).get(ctx, body.mailboxId)).address;
        }
        const state = oauthState(randomBytes);
        const pkce = pkcePair(randomBytes);
        const sealed = await deps.keyProvider.encrypt(pkce.verifier);
        const returnTo = safeReturnPath(body.returnTo, appOrigin(deps));
        // Through the erasure fence, as the Microsoft start: sealed ceremony state never lands on an erased account.
        await withAccountTx(ctx, async (tx) => {
          await createOAuthCeremony(tx as unknown as Tx, {
            state,
            accountId: ctx.accountId,
            provider: GOOGLE_MAIL_PROVIDER,
            codeVerifierEnc: sealed.ciphertext,
            codeVerifierKeyVersion: sealed.keyVersion,
            returnTo,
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
      if (error !== null) {
        const reason = error.length > ERROR_MAX ? "consent_failed" : classifyGoogleConsentFailure(error);
        return seeOther(bounceUrl(deps, { oauth: "error", reason, provider: "google" }));
      }
      if (!STATE.test(state) || !CODE.test(code)) {
        return seeOther(bounceUrl(deps, { oauth: "error", reason: "state_invalid", provider: "google" }));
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
        if (spent.outcome === "unknown") {
          // A read that fails is the answer it refines: the invalid link.
          const own = await oauthCeremonySpentBy(deps.db, { state, accountId: ctx.accountId, provider: GOOGLE_MAIL_PROVIDER })
            .catch(() => false);
          throw own ? spentState() : invalidState();
        }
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
        const client = deps.googleMail;
        if (!client) throw unconfigured();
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

        // (4) Gmail itself must be granted: Google's consent lets a person untick it.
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
        // (5) The address is Google's verified one. The person never types it.
        const address = googleAddressFromIdToken(tokens.idToken);
        if (!address) {
          throw new ServiceError("oauth_no_address", 502,
            "Google did not say which Gmail address was signed in, so nothing was saved.", { reason: "no_address" });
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
        }, { probe: makeImapProbe(deps) });

        await noteConnectAttempt(deps, { door: "oauth_complete" });
        return jsonResponse(
          { mailbox: result.mailbox, created: result.created, returnTo: row.returnTo },
          { status: result.created ? 201 : 200 },
        );
      } catch (err) {
        await noteConnectAttempt(deps, { door: "oauth_complete", error: err });
        throw err;
      }
    },
  },
];
