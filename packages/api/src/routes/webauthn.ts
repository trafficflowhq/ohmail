import { serviceContext } from "../context.js";
import type { Route } from "../router.js";
import { clientKind, json, noContent, readBody } from "./shared.js";
import { auth, enrollmentResult, webSession } from "./shared-cloud.js";

/**
 * WebAuthn / passkeys (primary 2FA). The two registration legs are `enrollmentOk`: they are the
 * enrollment surface an enrollment-scoped session exists to reach, and `register/verify` is where
 * the first factor lands — so also where that session is exchanged for a full one
 * (`enrollmentResult` moves the new tokens into cookies for web or leaves them in the body for
 * bearer). They carry no `stepUp` flag because an enrollment session must pass and can never
 * satisfy step-up; the conditional rule — enrollment scope may enroll its first factor, a full
 * session needs a recent 2FA — is enforced in `AuthService.requireEnrollmentOrStepUp`, which
 * reads the scope from the session row.
 */
export const webauthnRoutes: Route[] = [
  {
    method: "POST",
    pattern: "/auth/2fa/webauthn/register/options",
    relay: true,
    cost: "ceremony",
    options: { enrollmentOk: true },
    handler: async (req, deps) => json(await auth(deps).webauthnRegisterOptions(serviceContext(deps, req)), 200),
  },
  {
    method: "POST",
    pattern: "/auth/2fa/webauthn/register/verify",
    relay: true,
    cost: "ceremony",
    options: { enrollmentOk: true },
    handler: async (req, deps) => {
      const body = await readBody<{ credential: unknown; label: string }>(req);
      const result = await auth(deps).webauthnRegisterVerify(
        serviceContext(deps, req), body, { client: clientKind(deps) },
      );
      return enrollmentResult(deps, result);
    },
  },
  /* The person's own passkeys, in Settings. None is `enrollmentOk`: a session that has yet to prove a factor neither
     reads nor changes them. Removing one asks for a fresh factor, here and once more inside `AuthService.passkeyRemove`. */
  {
    method: "GET",
    pattern: "/auth/passkeys",
    relay: true,
    cost: "ceremony",
    handler: async (req, deps) => json(await auth(deps).passkeys(serviceContext(deps, req)), 200),
  },
  {
    method: "PATCH",
    pattern: "/auth/passkeys/:id",
    relay: true,
    cost: "ceremony",
    handler: async (req, deps, params) => {
      const body = await readBody<{ label: unknown }>(req);
      await auth(deps).passkeyRename(serviceContext(deps, req), { id: params.id!, label: body.label });
      return noContent();
    },
  },
  {
    method: "DELETE",
    pattern: "/auth/passkeys/:id",
    relay: true,
    cost: "ceremony",
    options: { stepUp: true },
    handler: async (req, deps, params) => {
      await auth(deps).passkeyRemove(serviceContext(deps, req), { id: params.id! });
      return noContent();
    },
  },
  {
    method: "POST",
    pattern: "/auth/2fa/webauthn/assert/options",
    relay: true,
    cost: "ceremony",
    options: { public: true },
    handler: async (req, deps) => {
      const body = await readBody<{ loginToken: string }>(req);
      return json(await auth(deps).webauthnAssertOptions(serviceContext(deps, req), body), 200);
    },
  },
  {
    // Public step-two: verifies the assertion and establishes the web session.
    method: "POST",
    pattern: "/auth/2fa/webauthn/assert/verify",
    relay: false,  /* resolves a credential from the request body */
    cost: "ceremony",
    options: { public: true, credentialSubject: true },
    handler: async (req, deps) => {
      const body = await readBody<{ loginToken: string; credential: unknown }>(req);
      return webSession(deps, req, (ctx) => auth(deps).webauthnAssertVerify(ctx, body));
    },
  },
];
