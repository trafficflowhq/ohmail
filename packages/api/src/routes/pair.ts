/* THE `/auth` ENTRY, not the barrel — the Phase 3 retarget. The full barrel would drag
 * `nodemailer` (its `SmtpMailer` re-export) and the paid-gate registration (its one import-time
 * side effect) into every bundle that mounts a pairing route, which the desktop-host door
 * (`routes/desktop-host.ts` — it mounts the redeem below) now is. The invite-grant redeem — the
 * one arm that queries the Cloud-half `invites` table — arrives through the dependency bag
 * instead (`inviteRedeem` below), so this module's import graph is shippable from the mail half
 * alone. */
import {
  mintPairingToken, listPairingTokens, revokePairingToken, pairingLinkState,
  redeemDevicePair, redeemAppHandoff, mintAppHandoff,
  type AppHandoffTarget, type PairingGrant, type PairedDeviceKind, type PairedDeviceSessionMinter,
} from "@trafficflow/services/auth";
import { withSessionAcquireCeiling } from "../middleware.js";
import { rotateNativeRefresh, sessionLifecycle } from "./session-lifecycle.js";
import { ServiceError } from "@trafficflow/services/mail";
import { silentLogger } from "@trafficflow/core/mail";
import { serviceContext } from "../context.js";
import { presentedResumeMarker } from "../cookies.js";
import type { ApiDeps } from "../deps.js";
import { errorResponse } from "../responses.js";
import type { Route } from "../router.js";
import { json, noContent, readBody } from "./shared.js";

/**
 * A JSON body read as a plain object. `readBody` returns whatever `JSON.parse` produced, and
 * `null`, `[]` and a bare primitive are all valid JSON — so a handler that reads `b.grant` off
 * the raw result throws a `TypeError` on any of them, which surfaces as a 500 for what is a
 * client sending a well-formed body of the wrong SHAPE. Coercing a non-object to `{}` lets the
 * field reads yield `undefined` and the ordinary `validation_failed` path answer 400.
 */
async function readObjectBody<T extends Record<string, unknown>>(req: Request): Promise<Partial<T>> {
  const raw = await readBody<unknown>(req);
  return (raw !== null && typeof raw === "object" && !Array.isArray(raw)) ? (raw as Partial<T>) : {};
}

/**
 * The session minter for the device-pair arm — `deps.services.auth`, which every composition
 * that mounts this table fills (the hosted `AuthService` IS one; the desktop-host door will
 * wire the bare lifecycle). Read through an accessor so a misconfigured bag is the same clean
 * 500 `shared-cloud.ts#auth` answers, not a TypeError mid-ceremony. Deliberately NOT that
 * accessor itself: this module needs only {@link PairedDeviceSessionMinter}, and importing the
 * cloud accessor would put `deps-cloud.ts` — a private module — back into a file the engine
 * bundle is about to carry.
 */
function sessionMinter(deps: ApiDeps): PairedDeviceSessionMinter {
  const svc = deps.services?.auth;
  if (!svc) throw new ServiceError("internal", 500, "auth service not configured");
  return svc;
}

/**
 * The pairing ceremony (`/pair*`) — mint/list/revoke on the self-host and hosted tables; the
 * anonymous redeem is its own export below (the desktop-host door mounts the redeem alone). What
 * each composition may mint and redeem is decided by one bag member, `services.inviteRedeem`,
 * never a variant handler: the hosted deployment wires none, so its ceremony is device-pair only
 * in both directions — a grant a composition cannot redeem must not be mintable on it. `/hello`'s
 * `features.pairing` makes each mount honest; censuses prove the tables. Mint and revoke are
 * step-up-gated (`ceremony`); the list is `read`; redeem is `public + raw`, `unauthenticated` —
 * the token IS the credential; entropy is the defence (256-bit single-use, TTL-bounded).
 */
const pairCeremonyRoutes: Route[] = [
  {
    method: "POST",
    pattern: "/pair",
    relay: true,
    cost: "ceremony",
    options: { stepUp: true },
    handler: async (req, deps) => {
      const b = await readObjectBody<{ grant?: unknown; label?: unknown; ttlSeconds?: unknown }>(req);
      // THE COMPOSITION GUARD, keyed on the SAME bag member the redeem's invite arm refuses on:
      // a composition that wires no invite bridge cannot redeem an invite, so it must not mint
      // one — the token would be a dead credential, refused later in the hand of whoever it was
      // given to. On the hosted table (which wires no `inviteRedeem`) this is what makes the
      // mount device-pair only; on the standalone server the port is wired and this branch is
      // never taken. The refusal is the redeem arm's exact sentence shape, so the two halves of
      // one absence read as one fact.
      if (b.grant === "invite" && !deps.services?.inviteRedeem) {
        throw new ServiceError(
          "validation_failed", 400, 'grant "invite" is not mintable on this server',
        );
      }
      // The casts carry wire input into the service, whose runtime whitelist and bounds are the
      // actual gate (`mintPairingToken` refuses an unknown grant and a non-integer ttl) — the
      // same division `readBody` already establishes for every other handler.
      const minted = await mintPairingToken(serviceContext(deps, req), {
        grant: b.grant as PairingGrant,
        label: typeof b.label === "string" ? b.label : null,
        ...(b.ttlSeconds !== undefined ? { ttlSeconds: b.ttlSeconds as number } : {}),
      });
      // The raw token's ONE appearance. It is not in the list read and not at rest anywhere.
      return json(minted, 200);
    },
  },
  {
    method: "GET",
    pattern: "/pair",
    relay: true,
    cost: "read",
    handler: async (req, deps) =>
      json({ items: await listPairingTokens(serviceContext(deps, req)) }, 200),
  },
  {
    method: "DELETE",
    pattern: "/pair/:id",
    relay: true,
    cost: "ceremony",
    options: { stepUp: true },
    handler: async (req, deps, params) => {
      const revoked = await revokePairingToken(serviceContext(deps, req), params.id!);
      // `false` is one answer for every miss (spent, expired, someone else's, unknown): the
      // caller's own GET /pair already distinguishes their rows, and nothing else's are theirs
      // to probe.
      if (!revoked) throw new ServiceError("not_found", 404, "no live pairing token of yours has this id");
      return noContent();
    },
  },
];

/**
 * The anonymous redeem, as its own export — one route object on three tables: the self-host and
 * hosted tables (via {@link pairRoutes}, whole) and the desktop-host door (this array alone).
 * Being the same object everywhere keeps the burn semantics, the error envelope and the no-cookie
 * answer from forking. What keeps each mount honest is the dependency bag, not a variant handler:
 * the desktop door and the hosted deployment wire no `inviteRedeem`, so the invite arm refuses
 * `validation_failed` on both, and the desktop's `services.auth` is the bare `SessionLifecycle`,
 * which is all the device-pair arm needs.
 */
export const pairRedeemRoutes: Route[] = [
  {
    method: "POST",
    pattern: "/pair/redeem",
    relay: false,  /* resolves a credential from the request body */
    cost: "unauthenticated",
    // Not `anonymous` any more — the flag made a rule unenforceable: that pipeline omits
    // `withSession`, so `ctx.accountId` was always empty and `refuseCrossAccountCredential` could
    // never fire — a browser signed in as A could redeem B's pairing token and be handed B's
    // session, while every other door answered 409. `raw` and not plain `public`, and the
    // difference is CSRF: full `public` adds `withCsrf`, and a redeem from a browser carrying the
    // minter's cookies would need a token it cannot have (a case the pairing suite pins).
    // RAW_PIPELINE gives the session resolution this needs without CSRF or idempotency; safe
    // without the envelope because the handler catches its own errors on every branch. It is also
    // the first raw mutation — which `withRequestGuard` in that chain was kept for. `public`
    // still means no session required; `cost` is unchanged, so the census pairing holds.
    options: { public: true, raw: true, credentialSubject: true },
    handler: async (req, deps) => {
      try {
        const b = await readObjectBody<{
          grant?: unknown; token?: unknown; email?: unknown; kind?: unknown; previousSession?: unknown; verifier?: unknown;
        }>(req);
        const token = typeof b.token === "string" ? b.token : "";
        const ctx = serviceContext(deps, req);
        if (b.grant === "invite") {
          // Absent port ⇒ this composition's database has no `invites` table to bridge to (the
          // desktop-host door's exact position) — a 400 the redeemer can act on, never a 42P01
          // dressed as a 500. The self-host composition wires the real function.
          const redeemInvite = deps.services?.inviteRedeem;
          if (!redeemInvite) {
            return errorResponse(
              "validation_failed", 400, 'grant "invite" is not redeemable on this server',
            );
          }
          const invite = await redeemInvite(ctx, {
            token, email: typeof b.email === "string" ? b.email : "",
          });
          // The client's next move is `POST /auth/register` with this code — the existing
          // invite path. Whether the account starts email-verified is the minted invite row's
          // `confers_verified`, decided in the service from the CONSUMED TOKEN's own record
          // (first-boot ownerless token: yes; a user's token: no — see `redeemInviteGrant`).
          // This handler forwards `token` and `email` and nothing else, so no wire field can
          // reach that decision.
          return json({ grant: "invite", invite }, 200);
        }
        if (b.grant === "app-handoff") {
          // A phone app's handoff to its sibling: the code and the verifier of the challenge it was minted for, and
          // the phone's kind; the same envelope, no cookie, and the same cross-account refusal as a scanned code's.
          const { tokens, calendarOnly } = await redeemAppHandoff(ctx, sessionMinter(deps), {
            token,
            verifier: typeof b.verifier === "string" ? b.verifier : "",
            kind: b.kind as PairedDeviceKind,
          });
          return json({ grant: "app-handoff", tokens, ...(calendarOnly ? { scope: "calendar" } : {}) }, 200);
        }
        if (b.grant === "device-pair" || b.grant === "calendar-pair") {
          const calendarOnly = b.grant === "calendar-pair";
          if (calendarOnly && !deps.services?.calendar) {
            return errorResponse("not_found", 404, "calendar pairing is unavailable");
          }
          // `kind` is the redeemer's own declaration — "web" when absent, whitelist-gated in
          // the service BEFORE the burn (the same wire-input division as the mint's `grant`).
          // `previousSession`: the install's previous family on this host, honoured for the same kind only.
          const minting = { ...ctx, supersedesInstall: presentedResumeMarker(b.previousSession) };
          const { tokens } = await redeemDevicePair(minting, sessionMinter(deps), {
            token,
            calendarOnly,
            ...(b.kind !== undefined ? { kind: b.kind as PairedDeviceKind } : {}),
          });
          // The bearer pair and nothing else — `POST /auth/desktop-claim`'s shape. No cookie:
          // a token shown on a screen must not be spendable into a browser session.
          return json({ grant: b.grant, tokens, ...(calendarOnly ? { scope: "calendar" } : {}) }, 200);
        }
        return errorResponse("validation_failed", 400, 'grant must be "invite" or "device-pair"');
      } catch (e) {
        // The ANONYMOUS pipeline has no error envelope above this handler, so the mapping AND the
        // structured logging `withErrorEnvelope` does for every other route both happen here —
        // same envelope, same codes, same 5xx trace — and anything unexpected is a content-free
        // 500, never a stack. Without the log a persistent redeem outage (a driver fault, a
        // session-mint throw) would leave no request/error-class record anywhere, which is
        // exactly the observability the envelope middleware exists to guarantee.
        const log = deps.logger ?? silentLogger;
        if (e instanceof ServiceError) {
          if (e.httpStatus >= 500) {
            log.error("request_failed", {
              method: req.method, route: "/pair/redeem", status: e.httpStatus, code: e.code, err: e,
            });
          }
          return errorResponse(e.code, e.httpStatus, e.message, e.details, e.retryable);
        }
        log.error("request_unhandled", { method: req.method, route: "/pair/redeem", status: 500, err: e });
        return errorResponse("internal", 500, "internal error");
      }
    },
  },
];

/**
 * IS THIS LINK STILL GOOD — asked by the HASH of its token, so the asking spends nothing and
 * carries nothing redeemable; the redeem stays the one request that holds the raw token. One
 * read, no write, `unknown` for every miss. Mounted wherever the redeem is, so a client can ask
 * before it configures anything. Its defence is the redeem's: a 256-bit value nobody can guess.
 */
export const pairStateRoutes: Route[] = [
  {
    method: "POST",
    pattern: "/pair/state",
    relay: false,
    cost: "ceremony",
    options: { public: true },
    handler: async (req, deps) => {
      const b = await readObjectBody<{ tokenHash?: unknown; grant?: unknown }>(req);
      if (b.grant === "invite" && !deps.services?.inviteRedeem) return json({ state: "unknown" }, 200);
      if (b.grant !== undefined && b.grant !== "invite" && b.grant !== "device-pair") {
        throw new ServiceError("validation_failed", 400, "Unsupported link grant.");
      }
      return json({ state: await pairingLinkState(serviceContext(deps, req), b.tokenHash, b.grant) }, 200);
    },
  },
];

/**
 * The whole ceremony — mint, list, revoke AND the redeem — for `routes/self-host.ts` and for
 * the hosted table in `routes/index.ts` (the managed device-pairing mount). The members are the
 * two arrays above, spread, so the self-host mounts, the hosted mounts and the desktop-host
 * redeem are the same objects and cannot drift.
 */
/** An SHA-256 challenge: the receiving app's, base64url SHA-256 of a verifier only it holds. */
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;

/**
 * ONE PHONE APP HANDS ITS SIGN-IN TO ITS SIBLING ON THE SAME PHONE: the native rotation (`/auth/refresh`'s body
 * branch, with its refusals, its erased answer and its cross-account refusal exactly as there), and then a handoff
 * code minted on the pair it answered, bound to the receiving app's challenge (`mintAppHandoff`). No step-up: the
 * rotation's cost is the caller's refresh token. A refusal or a fault of the mint never loses the rotated pair: the
 * answer carries the pair and `handoff: null` with the refusal's word. Under `/pair/`, which every packaged proxy
 * routes to the API and where no browser sends a refresh cookie; it reads none. Not relayed and not on the page's door.
 */
export const pairHandoffRoutes: Route[] = [
  {
    method: "POST",
    pattern: "/pair/handoff",
    relay: false,  /* resolves a credential from the request body */
    cost: "ceremony",
    options: { public: true, credentialSubject: true, credentialLookup: true, replaySafe: true, middleware: [withSessionAcquireCeiling] },
    handler: async (req, deps) => {
      const b = await readObjectBody<{ refreshToken?: unknown; attemptId?: unknown; challenge?: unknown; target?: unknown }>(req);
      if (typeof b.refreshToken !== "string" || (b.attemptId !== undefined && typeof b.attemptId !== "string")
        || typeof b.challenge !== "string" || !CHALLENGE.test(b.challenge) || (b.target !== "ohmail" && b.target !== "ohcal")) {
        throw new ServiceError("validation_failed", 400, "refreshToken, a SHA-256 challenge and the target app are required");
      }
      const rotated = await rotateNativeRefresh(req, deps, {}, { refreshToken: b.refreshToken, attemptId: b.attemptId as string | undefined });
      if (rotated instanceof Response) return rotated;
      let handoff: { token: string; expiresIn: number } | null = null;
      let handoffRefused: string | undefined;
      try {
        handoff = await mintAppHandoff(serviceContext(deps, req), sessionLifecycle(deps), {
          renewed: rotated.tokens.refreshToken, challenge: b.challenge, target: b.target as AppHandoffTarget,
        });
      } catch (e) {
        handoffRefused = e instanceof ServiceError ? e.code : "internal";
        if (!(e instanceof ServiceError) || e.httpStatus >= 500) {
          (deps.logger ?? silentLogger).error("request_failed", { method: req.method, route: "/pair/handoff", status: 500, err: e });
        }
      }
      const answer = json({ tokens: rotated.tokens, handoff, ...(handoffRefused ? { handoffRefused } : {}) }, 200);
      answer.headers.set("Cache-Control", "no-store");
      return answer;
    },
  },
];

export const pairRoutes: Route[] = [...pairCeremonyRoutes, ...pairRedeemRoutes, ...pairStateRoutes, ...pairHandoffRoutes];
