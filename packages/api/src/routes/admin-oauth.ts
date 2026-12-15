import { silentLogger } from "@trafficflow/core";
import {
  readOAuthProviderConfig, writeOAuthProviderConfig, resolveOAuthProviderConfig,
  webRedirectUri, MICROSOFT_PROVIDER, MS_DEFAULT_SCOPES,
} from "@trafficflow/db/cloud";
import { MS_TENANT_RE } from "@trafficflow/core";
import { actorOf, resolveStaffSession, staffTokenOf, type StaffIdentity } from "./admin-staff.js";
import { recordStaffEvents, adoptRequestId, rolesAdmit, staffDb } from "../staff-audit.js";
import type { StaffAuditAction, StaffRole } from "@trafficflow/services";
import { withStaffStepUp } from "../staff-step-up.js";
import { presentsSecret, secretRouteJson as json } from "../secret-auth.js";
import type { ApiDeps } from "../deps.js";
import type { Handler, Route } from "../router.js";

/**
 * `POST /admin/oauth/microsoft` (read) and `/save` (write) — the Entra application registration,
 * managed from the console. A lapsed client secret stops every oauth mailbox refreshing (a
 * `connect` failure: nothing quarantines, nothing syncs), so the registration lives in a row, env
 * as bootstrap — `resolveOAuthProviderConfig` prefers the row, falls back to `MS_OAUTH_*` (with
 * `MICROSOFT_*` aliases), the precedence in one function. The same two credentials as every admin
 * write, the read included. Both run on `deps.db`. The secret is write-only: the read projects
 * `secretSet: boolean`, absent means "leave it alone", `clientSecret: null` is the only clear; a
 * suite asserts the plaintext appears in neither serialized response.
 *
 * WHICH APPLICATION A CONSENT GOES TO IS NOT THE CONSOLE'S TO CHOOSE. The client id, tenant,
 * redirect URIs and scopes decide where a person's Microsoft consent and every later token refresh
 * are sent; a staff identity able to change them could name an application it controls and collect
 * the grant of everyone who connects or reconnects Outlook. The save refuses any of them that
 * differs from what the product uses now ({@link identityLocked}); they are set by the deployment
 * (`MS_OAUTH_*`, or the row written outside this route). Staff rotate or clear the secret, flip the
 * switch and leave a note: at worst a denial of service, never a grant sent elsewhere.
 */

/** A note shorter than this is refused, the same floor `admin-actions.ts` enforces. */
const MIN_NOTE_LENGTH = 8;

const MAX_FIELD = 512;

const str = (v: unknown): string => (typeof v === "string" ? v : "");

const list = (v: unknown): string[] | undefined => {
  if (v === undefined) return undefined;
  if (!Array.isArray(v)) return undefined;
  return v
    .filter((x): x is string => typeof x === "string")
    .map((x) => x.trim())
    .filter((x) => x.length > 0);
};

/** A one-line field as the save reads it: absent stays absent, anything else trimmed and capped. */
const field = (v: unknown): string | undefined => (v === undefined ? undefined : str(v).trim().slice(0, MAX_FIELD));

/** A refusal decided before anything is written, recorded on the audit row with its code. */
interface Refusal { status: number; code: string; currentUpdatedAt?: string | null }

/**
 * THE APPLICATION'S IDENTITY AS THE BODY NAMES IT, against the one the product uses now. Each of
 * the four fields the body carries must equal its current value, in order for the lists; an absent
 * field is "leave it alone" and is not compared. The current value is the resolver's own answer
 * (row, else environment), read without decrypting the secret, which this check never needs. True
 * when anything differs.
 */
async function identityLocked(body: Record<string, unknown>, deps: ApiDeps): Promise<boolean> {
  const asked = {
    clientId: field(body.clientId),
    tenant: field(body.tenant),
    redirectUris: list(body.redirectUris),
    scopes: list(body.scopes),
  };
  if (Object.values(asked).every((v) => v === undefined)) return false;
  const now = await resolveOAuthProviderConfig({
    tx: deps.db,
    decrypt: async () => "",
    bootstrap: deps.msOAuth,
    provider: MICROSOFT_PROVIDER,
  });
  const sameList = (a: readonly string[] | undefined, b: readonly string[]): boolean =>
    a === undefined || (a.length === b.length && a.every((x, i) => x === b[i]));
  return (asked.clientId !== undefined && asked.clientId !== now.clientId)
    || (asked.tenant !== undefined && asked.tenant !== now.tenant)
    || !sameList(asked.redirectUris, now.redirectUris)
    || !sameList(asked.scopes, now.scopes);
}

/**
 * THE SAVE'S REFUSALS, all decided before the audit row so the row records the refusal by name:
 * the note, the shapes, and then the identity. The shapes come first, so a malformed tenant is
 * still told it is malformed rather than only that it is not the console's to change.
 */
async function checkSave(body: Record<string, unknown>, deps: ApiDeps): Promise<Refusal | null> {
  if (str(body.note).trim().length < MIN_NOTE_LENGTH) return { status: 400, code: "note_required" };
  // VALIDATED BEFORE IT IS STORED, not when it is first interpolated into a URL. The derivation in
  // `packages/core` still refuses a bad tenant too, because this is not the only writer a row could
  // ever have.
  const tenant = field(body.tenant);
  if (tenant !== undefined && tenant.length > 0 && !MS_TENANT_RE.test(tenant)) return { status: 400, code: "tenant_invalid" };
  // A redirect URI is a URL the browser will be sent to and, at the exchange, a value replayed to
  // Microsoft. `https://` is required for the web ceremony; `http://localhost` is admitted because
  // that is the desktop flow's loopback and the operator's list is a record of what Azure holds.
  for (const uri of list(body.redirectUris) ?? []) {
    const okHttps = uri.startsWith("https://");
    const okLoopback = uri.startsWith("http://localhost") || uri.startsWith("http://127.0.0.1");
    if (!okHttps && !okLoopback) return { status: 400, code: "redirect_uri_invalid" };
  }
  /**
   * THE REVISION THE FORM WAS RENDERED FROM. Absent means the caller is not participating (a
   * script, an older console); a value must match what is stored, and `null` asserts there was
   * no row. Two operators with the panel open otherwise overwrite each other's registration while
   * each keeps their own secret — and neither is told.
   */
  if (body.expectedUpdatedAt !== undefined) {
    const current = await readOAuthProviderConfig(deps.db, MICROSOFT_PROVIDER);
    const stored = current ? current.updatedAt.toISOString() : null;
    const expected = body.expectedUpdatedAt === null ? null : str(body.expectedUpdatedAt);
    if (stored !== expected) {
      return { status: 409, code: "stale_revision", currentUpdatedAt: stored };
    }
  }

  if (await identityLocked(body, deps)) return { status: 403, code: "registration_locked" };
  return null;
}

type StaffRun = (
  body: Record<string, unknown>,
  staff: StaffIdentity,
  deps: ApiDeps,
) => Promise<{ status: number; body: unknown }>;

/**
 * The wrapper: unarmed ⇒ 404, shared secret ⇒ 401, live staff session ⇒ 401, JSON body, `no-store`.
 *
 * A SECOND copy of this shape exists in `admin-actions.ts` (`staffMailboxWriteRoute`), and that
 * is worth naming rather than leaving to be noticed: the two differ only in which id they
 * validate, and merging them is owed. It is not done in this
 * change because the merge touches the two routes the staff-write mutation guards are written against, and a
 * refactor that moves those checks in the same diff as a new auth surface is a refactor whose
 * guards nobody watched fail.
 */
/** The application registration is infrastructure: `ops` and `owner` read and change it. */
const OAUTH_CONFIG_ROLES: readonly StaffRole[] = ["ops", "owner"];

function staffConfigRoute(
  name: string, action: StaffAuditAction, run: StaffRun,
  check?: (body: Record<string, unknown>, deps: ApiDeps) => Promise<Refusal | null>,
): Handler {
  return async (req, deps) => {
    const cfg = deps.admin;
    const log = (deps.logger ?? silentLogger).child({ route: `/admin/oauth/${name}` });
    if (!cfg || cfg.secret.trim().length === 0) return json(404, { error: { code: "not_found" } });

    if (!presentsSecret(req, cfg.secret)) {
      log.warn("admin_oauth_unauthorized", {});
      return json(401, { error: { code: "unauthorized" } });
    }

    let body: Record<string, unknown>;
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      return json(400, { error: { code: "bad_request" } });
    }

    const staff = await resolveStaffSession(staffDb(deps), staffTokenOf(body), deps.now());
    if (!staff) {
      log.warn("admin_oauth_no_staff_session", {});
      return json(401, { error: { code: "staff_session_required" } });
    }

    // Recorded BEFORE the read or the write runs; no record, no answer. A refusal the route decides
    // before writing (the role, then the save's own check) is recorded as a refusal, by its code.
    const event = { requestId: adoptRequestId(req, deps), at: deps.now(), actor: actorOf(staff), action };
    let refused: Refusal | null = rolesAdmit(staff.roles, OAUTH_CONFIG_ROLES) ? null : { status: 403, code: "role_required" };
    if (refused === null && check) {
      try {
        refused = await check(body, deps);
      } catch (err) {
        log.error("admin_oauth_failed", { err });
        return json(503, { error: { code: "admin_oauth_failed" } });
      }
    }
    try {
      await recordStaffEvents(staffDb(deps), [refused
        ? { ...event, outcome: "refused", refusalCode: refused.code }
        : { ...event, outcome: "ok" }]);
    } catch (err) {
      log.error("admin_audit_failed", { err });
      return json(503, { error: { code: "audit_failed" } });
    }
    if (refused) return json(refused.status, {
      error: { code: refused.code },
      ...(refused.currentUpdatedAt !== undefined ? { currentUpdatedAt: refused.currentUpdatedAt } : {}),
    });

    try {
      const out = await run(body, staff, deps);
      return json(out.status, out.body);
    } catch (err) {
      // `raw`: nothing above this catches, and the THROWN VALUE goes over — not its text. This
      // comment used to say the opposite, that stringifying was the safe form because a save
      // carries the plaintext client secret. It is the other way round: the logger never echoes
      // the object, it reduces it to `errorClass` + `errorCode`, and `String(err)` was the one
      // form that put the message — which can quote the body it failed on — into `errorText`.
      log.error("admin_oauth_failed", { err });
      return json(503, { error: { code: "admin_oauth_failed" } });
    }
  };
}

/**
 * WHAT THE CONSOLE IS TOLD. Everything except the secret.
 *
 * Both halves are reported and they answer different questions: the ROW is what the operator typed,
 * and the RESOLVED verdict is what the product will actually do — which differ whenever the row is
 * incomplete, disabled, or absent with env carrying the values. A screen that showed only the row
 * would say "configured" about a deployment whose flow refuses, and a screen that showed only the
 * verdict could not tell an operator which field to fill in.
 */
async function readConfig(
  _body: Record<string, unknown>, _staff: StaffIdentity, deps: ApiDeps,
): Promise<{ status: number; body: unknown }> {
  const row = await readOAuthProviderConfig(deps.db, MICROSOFT_PROVIDER);
  const resolved = await resolveOAuthProviderConfig({
    tx: deps.db,
    decrypt: (ct, kv) => deps.keyProvider.decrypt(ct, kv),
    bootstrap: deps.msOAuth,
    provider: MICROSOFT_PROVIDER,
  });
  return {
    status: 200,
    body: {
      ok: true,
      provider: MICROSOFT_PROVIDER,
      /** `null` ⇒ no row at all; env is the only possible source. */
      stored: row
        ? {
          clientId: row.clientId,
          tenant: row.tenant,
          redirectUris: row.redirectUris,
          scopes: row.scopes,
          enabled: row.enabled,
          // THE ONLY THING SAID ABOUT THE SECRET, ever. See the file header.
          secretSet: row.clientSecretEnc != null,
          updatedAt: row.updatedAt.toISOString(),
          updatedBy: row.updatedBy,
          note: row.note,
        }
        : null,
      effective: {
        source: resolved.source,
        enabled: resolved.enabled,
        gap: resolved.gap,
        clientId: resolved.clientId,
        tenant: resolved.tenant,
        redirectUris: resolved.redirectUris,
        scopes: resolved.scopes,
        secretSet: resolved.clientSecret.length > 0,
        /** Which of the registered URIs the browser ceremony will name. */
        webRedirectUri: webRedirectUri(resolved),
      },
      defaults: { scopes: MS_DEFAULT_SCOPES },
      at: deps.now().toISOString(),
    },
  };
}

/**
 * Runs only behind {@link checkSave}: the note is present, the shapes are valid, and any identity
 * field the body carries equals the current one. Writing that echo is what turns a registration the
 * environment names into a row on the first save, so it is written, never dropped.
 */
async function saveConfig(
  body: Record<string, unknown>, staff: StaffIdentity, deps: ApiDeps,
): Promise<{ status: number; body: unknown }> {
  const note = str(body.note).trim();

  /**
   * THE SECRET. Encrypted here and never held anywhere else.
   *
   * Three cases and they are distinguished by JS's own two absences, which is worth stating because
   * a reader will suspect a bug: `undefined` (the key is not in the body) means LEAVE IT ALONE, and
   * that is what makes the form's write-only field work — the console omits the key unless somebody
   * typed something. `null` is an explicit clear. A non-empty string is a new secret. An EMPTY
   * string is treated as `undefined`, because a form that submits `""` for an untouched password
   * field is the normal browser behaviour and must not erase a working registration.
   */
  let clientSecret: { ciphertext: string; keyVersion: number } | null | undefined;
  if (body.clientSecret === null) {
    clientSecret = null;
  } else if (typeof body.clientSecret === "string" && body.clientSecret.trim().length > 0) {
    const enc = await deps.keyProvider.encrypt(body.clientSecret.trim());
    clientSecret = { ciphertext: enc.ciphertext, keyVersion: enc.keyVersion };
  }

  await writeOAuthProviderConfig(deps.db, {
    provider: MICROSOFT_PROVIDER,
    initialIdentity: deps.msOAuth,
    ...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}),
    ...(clientSecret !== undefined ? { clientSecret } : {}),
    updatedBy: staff.staffId,
    note,
    now: deps.now(),
  });

  // The read is re-run so the console renders the EFFECTIVE verdict after the write rather than
  // echoing what it just sent — which is how a form comes to show `enabled: true` beside a
  // registration the resolver refuses for a missing field.
  //
  // IT IS CAUGHT HERE, AND THAT IS THE POINT. The write is COMMITTED by the line above; letting a
  // failing re-read fall to the wrapper's catch turned it into a 503, which the console renders as
  // "The save failed on the server. Nothing was changed." — the opposite of what happened, to
  // somebody who will reasonably do it again. A read that fails after a commit makes the current
  // state UNKNOWN; it never makes the write untrue.
  let after: { status: number; body: unknown };
  try {
    after = await readConfig({}, staff, deps);
  } catch (err) {
    (deps.logger ?? silentLogger).child({ route: "/admin/oauth/microsoft/save" })
      .error("admin_oauth_reread_failed", { err });
    return {
      status: 200,
      body: { ok: true, saved: true, reread: false, action: "admin.oauth.microsoft.save", actor: staff.email },
    };
  }
  return {
    status: 200,
    body: {
      ...(after.body as Record<string, unknown>),
      saved: true,
      reread: true,
      action: "admin.oauth.microsoft.save",
      actor: staff.email,
    },
  };
}

/**
 * `public + anonymous + raw` and `cost: "unauthenticated"`, exactly as the other admin routes:
 * ANONYMOUS_PIPELINE resolves no customer session, so there is no account whose verification
 * state could be confused with anything — the authority is the shared secret plus a live
 * `staff_sessions` row inside the handler. Both are POST, including the read, and that is a
 * transport fact rather than a REST opinion: the staff session token rides in the body (the proxy
 * forwards the HttpOnly cookie there, the transport the staff routes already use), a GET has no
 * body, and a token in a header or query parameter puts a live credential into access logs.
 */
const OPTIONS = { public: true, anonymous: true, raw: true } as const;
/**
 * The SAVE additionally CARRIES `withStaffStepUp`: it is a write, and a write asks for a second
 * factor proved inside `STAFF_STEP_UP_WINDOW_SECONDS` (`packages/api/src/staff-step-up.ts`). The
 * READ does not, deliberately — it is a read over a POST transport because the session token has
 * to ride in a body, and asking an operator for a code to LOOK at the registration would train
 * them to type codes at prompts that are not writes.
 */
const WRITE_OPTIONS = { ...OPTIONS, middleware: [withStaffStepUp] } as const;
const COST = "unauthenticated" as const;

/* `relay: false` throughout: the hosted console's own surface, never forwarded by a Cloud-mode
 * install's relay. Declared per route because the field has no default. */
export const adminOAuthRoutes: Route[] = [
  { method: "POST", pattern: "/admin/oauth/microsoft", relay: false, cost: COST, options: OPTIONS, handler: staffConfigRoute("microsoft", "read.oauth_provider", readConfig) },
  { method: "POST", pattern: "/admin/oauth/microsoft/save", relay: false, cost: COST, options: WRITE_OPTIONS, handler: staffConfigRoute("microsoft/save", "write.oauth_provider", saveConfig, checkSave) },
];
