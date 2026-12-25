import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildPdfFrame, PDF_FRAME_CSP, PDF_FRAME_PATH } from "../../packages/app/pdf-preview/build.mjs";
import createNextIntlPlugin from "next-intl/plugin";
import { API_BASE, MARKETING_PATHS, ZONE_PATHS, rewritesFor } from "./routes.mjs";
import { GA_ID_VAR, assertMeasurementId, withAnalytics } from "./analytics.mjs";
import { STAGING_ORIGIN_VAR, assertStagingOrigin, stagingUploadSource, withStaging } from "./staging-origin.mjs";
import {
  ALLOWED_LANDING_ZONES, ZONE_BYPASS_VAR, ZONE_VAR, armedZone, resolveLandingZone,
} from "./landing-zone.mjs";
const withNextIntl = createNextIntlPlugin();

/* The route table is `routes.mjs` — one declaration read by this config AND by every
   guard, so the split cannot be spelled twice and go stale. Re-exported here because
   `next.config.mjs` is where the rest of the tree already imports these names from. */
export { OWN_PATHS, OWN_ROUTES, EDGE_PATHS, API_BASE, REFRESH_PATH, FLATHUB_VERIFICATION }
  from "./routes.mjs";

/**
 * SAME-ORIGIN SESSION TOPOLOGY — RE-DERIVED FOR ONE ORIGIN.
 *
 * The original defect: `mailoh.app` (this app) and `mailoh.io` (`api.mailoh.io`) were different
 * REGISTRABLE domains, so the API's cookie was third-party here — blocked by Safari ITP
 * today and on Chrome's 3PC deprecation path. The fix was topology, not cookie flags: the
 * browser only ever talks to its own origin, and Vercel proxies `/api/*` onward.
 *
 * ── WHAT THE COLLAPSE ONTO ONE ORIGIN CHANGED, AND WHAT IT DID NOT ──────────────────
 *
 * This app now serves `https://ohmail.app` itself: the marketing site to a stranger, the
 * mail client to a session, one hostname. There is no `app.ohmail.app` any more — it is a
 * redirect here. Two of the original arguments for this rewrite are therefore GONE, and
 * saying so is the point of this note:
 *
 *  • **The third-party-cookie argument died at the rename, not here.** `ohmail.app` and
 *    `api.ohmail.app` share a registrable domain, so they are same-SITE and a
 *    `SameSite=Strict` cookie is not blocked between them by any browser policy.
 *  • **The "landing is a different site" argument is gone outright.** The landing IS this
 *    origin now. Nothing about the rewrite protects the marketing page from the app or
 *    the other way round; `packages/services/src/auth/origins.ts` explains what replaced
 *    that separation and what it cost.
 *
 * ── WHY THE REWRITE IS STILL LOAD-BEARING, AND NOT VESTIGIAL ────────────────────────
 *
 * Because the cookie is HOST-ONLY. `packages/api/src/cookies.ts` sets no `Domain=`, so
 * `tf_session` written for `ohmail.app` is sent to `ohmail.app` and to nothing else —
 * `api.ohmail.app` included. Same-site does not mean same-host. A browser calling
 * `https://api.ohmail.app/sync` directly would therefore carry NO credential at all, and
 * the only way the session reaches the API is through this rewrite:
 *
 *   browser ──▶ https://ohmail.app/api/sync ──(Vercel rewrite)──▶ https://api.ohmail.app/sync
 *
 * That narrowness is the entire reason the merge was worth doing. Widening the cookie to
 * `.ohmail.app` would delete the need for the rewrite AND hand the session to every
 * present and future subdomain — `admin.` today, anything tomorrow. The rewrite is the
 * price of keeping the cookie narrow, and it is a price worth paying.
 *
 * Consequences, all of them the point:
 *  • `tf_session` / `tf_refresh` / `tf_csrf` are FIRST-PARTY cookies of `ohmail.app`,
 *    `SameSite=Strict; Secure; HttpOnly`, with NO `Domain=` — `packages/api/src/cookies.ts`
 *    is untouched and must stay that way;
 *  • no CORS, no preflight, no `credentials:"include"` in the client engine's HttpAdapter;
 *  • the API deploys, scales and rolls back independently of this app. Keeping
 *    `api.ohmail.app` a separate host is what preserves that, and it is deliberately NOT
 *    simplified away in this pass.
 *
 * ONE VARIABLE controls all of it: {@link TF_API_ORIGIN}. `middleware.ts` reads the same
 * variable to decide whether a session can be VALIDATED at all — an unarmed deployment
 * cannot prove a session and therefore always serves the landing.
 */

/** The env var that arms the topology. Unset ⇒ the rewrite does not exist. */
export const API_ORIGIN_VAR = "TF_API_ORIGIN";

/**
 * THE SELF-HOST BUILD ARM — `OHMAIL_FLAVOR=selfhost`, decided at BUILD time.
 *
 * On the managed deployment THIS APP owns the origin split: `rewrites()` proxies `/api/*` and
 * `/auth/refresh` to the API host, and `TF_API_ORIGIN` is the one variable that arms it. On a
 * self-hosted install the split belongs to the REVERSE PROXY in front of both containers
 * (`deploy/selfhost/proxy/Caddyfile` routes `/api/*`, `/auth/*`, `/events`, `/health`, `/hello` and
 * `/pair*` to the API container and everything else here), so this build must emit NO rewrite at
 * all — two owners of the same split is a request served twice or, worse, served differently.
 *
 * What the flavor changes, and the exact posture of each half:
 *
 *  · **`rewrites()` returns `[]`.** The proxy owns the split. A rewrite here would need a
 *    `TF_API_ORIGIN`, and on an operator's box that variable has no allow-listable value.
 *  · **`NEXT_PUBLIC_API_BASE` is armed to `/api` anyway.** The browser still calls its own
 *    origin — the proxy routes it — so the client bundle needs the base without the rewrite.
 *    This is the one composition where the two halves legitimately part ways, which is why the
 *    flavor is a COMPILED branch and not a second environment variable that could disagree.
 *  · **`TF_API_ORIGIN` set alongside the flavor FAILS THE BUILD.** It could only mean somebody
 *    is trying to arm both owners of the split at once.
 *  · **Anything other than `"selfhost"` or unset FAILS THE BUILD.** An absent value must select
 *    the managed behavior exactly; a misspelled one must never do so silently.
 *
 * What the flavor deliberately does NOT change (recorded so nobody hunts for it): the session
 * gate in `middleware.ts` still reads `TF_API_ORIGIN` at RUNTIME against the compiled allow-list
 * (`app/api-origin.ts`), and a self-host container sets no such variable — so the gate resolves
 * `null` and every request is answered with the marketing surface. That is the fail-closed state
 * the gate already defines, and wiring a self-host session gate (plus the first-run setup page)
 * is the first-run slice's work, not a side effect of a build flag.
 */
export const FLAVOR_VAR = "OHMAIL_FLAVOR";

/**
 * Is this a self-host build? Refuses anything but the two meaningful states — see
 * {@link FLAVOR_VAR}. Exported for the config suite.
 *
 * @param {Record<string, string | undefined>} env
 */
export function selfHostFlavor(env) {
  const raw = (env[FLAVOR_VAR] ?? "").trim();
  if (raw === "") return false;
  if (raw === "selfhost") return true;
  throw new Error(
    `${FLAVOR_VAR} must be "selfhost" or unset — a misspelled flavor must never select the managed build silently`,
  );
}

/** The variable Next inlines into the client bundle. DERIVED — never set by hand. */
export const API_BASE_VAR = "NEXT_PUBLIC_API_BASE";

/**
 * The flavor's INLINED companion — set to `"selfhost"` by the flavor branch, absent otherwise,
 * and never set by hand: it is derived from {@link FLAVOR_VAR} in exactly one place (the `env`
 * block below) so the compiled flavor and the build arm cannot disagree. `app/hello.ts` and
 * `middleware.ts` read it as `process.env.NEXT_PUBLIC_OHMAIL_FLAVOR`, which Next replaces at
 * build time — a compiled branch, not a runtime lookup (the distinction the TF_API_ORIGIN
 * incident in `app/api-origin.ts` is about).
 */
export const PUBLIC_FLAVOR_VAR = "NEXT_PUBLIC_OHMAIL_FLAVOR";

/** The build identity Next inlines for the (i) panel. DERIVED — never set by hand. */
export const BUILD_VAR = "NEXT_PUBLIC_BUILD";

/** The release version Next inlines beside the build. DERIVED — never set by hand. */
export const VERSION_VAR = "NEXT_PUBLIC_APP_VERSION";

/**
 * WHICH RELEASE IS THIS? Read from the workspace's own `package.json`, AT CONFIG TIME.
 *
 * The build sha answers "are we looking at the same build?"; this answers "which release is
 * this?", which is the question a person asks before reporting anything. Two facts, both on the
 * About pane, and they are derived the same way for the same reason: a hand-set variable is a
 * third copy of a number that already exists, and a third copy can disagree with the other two.
 *
 * ── READ FROM THE FILE, NEVER FROM THE ENVIRONMENT ────────────────────────────────────────
 *
 * `process.env.NEXT_PUBLIC_APP_VERSION ?? "dev"` in the component would compile, pass every test,
 * and put **"dev"** in front of a customer the first time a deployment was made without the
 * variable set — a wrong version number is worse than none, because it is quietly believed. The
 * version is not an aspect of the environment a build runs in; it is a property of the SOURCE
 * being built, so it is read from the source. There is no fallback branch and there must not be
 * one: a `package.json` with no `version` is a workspace that cannot state what it is, and that
 * is a build failure rather than a string to substitute.
 *
 * The root manifest and not this app's own, which carries `0.0.0` because it is a private
 * workspace member that is never published, and the release number belongs to the product rather
 * than to one of the four things built from it.
 */
export function appVersion() {
  const root = fileURLToPath(new URL("../../package.json", import.meta.url));
  const version = JSON.parse(readFileSync(root, "utf8")).version;
  if (typeof version !== "string" || version === "") {
    throw new Error(`${root} declares no "version" — the About pane cannot state which release this is`);
  }
  return version;
}

/**
 * A stable identifier for comparing releases without publishing the commit.
 * @param {Record<string, string | undefined>} env
 */
export const PLATFORM_COMMIT_VAR = "VERCEL_GIT_COMMIT_SHA";
export const RELEASE_DIGEST_VAR = "NEXT_PUBLIC_RELEASE_DIGEST";

function revision(env) {
  return (env[PLATFORM_COMMIT_VAR] ?? "").trim() || (env.TF_BUILD_VERSION ?? "").trim();
}

export function buildIdentity(env) {
  const sha = revision(env);
  return sha === "" ? "dev" : createHash("sha256").update(sha).digest("hex").slice(0, 12);
}


// Next loads this config before the TypeScript packages are built. Keep parity with buildToken.
export function releaseDigest(env) {
  const text = `${appVersion()}\u0000${revision(env).slice(0, 7) || "dev"}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/**
 * The only hosts this app is allowed to proxy live cookies to.
 *
 * A rewrite is not a redirect: the browser never sees it, so every `ohmail.app` session
 * cookie, `X-CSRF-Token` and mutation body is handed to whatever `TF_API_ORIGIN` names, and
 * that destination's `Set-Cookie` comes back as though `ohmail.app` had written it —
 * `Domain=ohmail.app` included. "Any http(s) origin with no path" is therefore not a
 * validation of anything that matters; one wrong environment variable is a full session
 * compromise with no code change and no review. So the target is a COMPILED allow-list, and
 * `TF_API_ORIGIN` selects from it rather than defining it.
 */
export const ALLOWED_API_ORIGINS = ["https://api.ohmail.app"];

/** Loopback is exempt: `pnpm dev` and the local topology-verification builds run against it. */
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/**
 * Validate and canonicalize the rewrite target.
 *
 * A typo here is the worst possible failure — the deployed webapp would proxy every API
 * call to a hostname that does not resolve, and the app would look broken with no clue
 * why. So an unusable value FAILS THE BUILD instead of shipping. `undefined`/`""` is not a
 * typo, it is "not armed yet", and returns `null`.
 *
 * @param {string | undefined} raw
 * @returns {string | null} an origin with no trailing slash, or null when unset
 */
export function apiOrigin(raw) {
  const value = (raw ?? "").trim();
  if (value === "") return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${API_ORIGIN_VAR} must be an absolute origin like https://api.ohmail.app`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error(`${API_ORIGIN_VAR} must be http(s)`);
  }
  // A path, query or fragment on the destination would be silently concatenated in front of
  // `/:path*`, producing requests no route matches — and, worse, a `request_hash` that
  // disagrees with the direct API host (the serverless host's prefix contract).
  if (url.pathname !== "/" || url.search !== "" || url.hash !== "") {
    throw new Error(`${API_ORIGIN_VAR} must be an ORIGIN only — no path, query or fragment`);
  }
  // `https://user:pass@api.ohmail.app` has origin `https://api.ohmail.app`, so the
  // allow-list below would pass it while the credentials rode along on every proxied
  // request. Refused explicitly rather than normalized away.
  if (url.username !== "" || url.password !== "") {
    throw new Error(`${API_ORIGIN_VAR} must not carry credentials`);
  }
  const loopback = LOOPBACK.has(url.hostname.toLowerCase());
  if (loopback) {
    // Any port, either scheme — this is a developer's machine, and there is no session on
    // it worth stealing that an attacker able to set this variable could not read anyway.
    return url.origin;
  }
  if (url.protocol !== "https:") {
    throw new Error(`${API_ORIGIN_VAR} must be https outside loopback — plaintext would carry session cookies in clear`);
  }
  if (!ALLOWED_API_ORIGINS.includes(url.origin)) {
    // Names the permitted set (compiled, public) and not the rejected value: config errors
    // are echoed by `/health`-style surfaces, and the habit of printing `env[X]` is how a
    // secret eventually gets printed.
    throw new Error(
      `${API_ORIGIN_VAR} must be one of ${ALLOWED_API_ORIGINS.join(", ")} (or a loopback origin for development)`,
    );
  }
  return url.origin;
}

/**
 * `NEXT_PUBLIC_API_BASE` must be DERIVED from {@link API_ORIGIN_VAR}, never supplied.
 *
 * Omitting the `env` key does not make the variable unavailable: Next inlines any
 * `NEXT_PUBLIC_*` present in the build environment (including from `.env*` files, which it
 * loads before this config). So the "one variable cannot disagree with itself" claim only
 * holds if a second, externally supplied value is a BUILD FAILURE. The two shapes it takes
 * are both live bugs: a stale `/api` with no rewrite behind it is a silently dead client,
 * and an ABSOLUTE origin turns every engine request cross-origin — sending bodies, and the
 * JS-readable `tf_csrf`, to a host of the setter's choosing.
 *
 * The one accepted case is the value this config would have derived anyway, because Next
 * may evaluate the config in a child process that already carries it.
 *
 * @param {string | undefined} supplied
 * @param {string | null} derivedOrigin
 */
export function assertApiBaseNotOverridden(supplied, derivedOrigin, selfhost = false) {
  if (supplied === undefined) return;
  // Both arming paths accept exactly the value this config derives anyway (Next may evaluate
  // the config in a child process that already carries it): the managed one when the rewrite
  // origin exists, the self-host one where the proxy owns the split and no origin ever will.
  if ((derivedOrigin !== null || selfhost) && supplied === API_BASE) return;
  throw new Error(
    `${API_BASE_VAR} is derived from ${API_ORIGIN_VAR} and must not be set in the build environment`,
  );
}

/**
 * THE FLAVOR'S PUBLIC TWIN MUST NOT BE SUPPLIABLE — the same rule as {@link
 * assertApiBaseNotOverridden}, and here it is SECURITY rather than topology hygiene.
 *
 * Next inlines every `NEXT_PUBLIC_*` variable present in the build environment whether or not
 * the `env` block below names it. So omitting {@link PUBLIC_FLAVOR_VAR} from a managed build's
 * env block does not stop a managed build whose ENVIRONMENT carries
 * `NEXT_PUBLIC_OHMAIL_FLAVOR=selfhost` from compiling the self-host branch of the session gate
 * — after which a second dashboard variable (`OHMAIL_INTERNAL_API_ORIGIN`) would point the
 * gate's bearer-carrying fetch at an arbitrary host on the next routine deploy. That is the
 * TF_API_ORIGIN incident (`app/api-origin.ts`), re-armed through the flavor, and it dies here:
 * the variable is DERIVED from {@link FLAVOR_VAR} and a build environment that supplies it
 * refuses to build — except for exactly the value a self-host build derives anyway, because
 * Next may evaluate this config in a child process that already carries the emitted env.
 *
 * @param {string | undefined} supplied
 * @param {boolean} selfhost
 */
export function assertPublicFlavorNotOverridden(supplied, selfhost) {
  if (supplied === undefined) return;
  if (selfhost && supplied === "selfhost") return;
  throw new Error(
    `${PUBLIC_FLAVOR_VAR} is derived from ${FLAVOR_VAR} and must not be set in the build ` +
      `environment — a supplied flavor could compile the self-host session gate into a managed build`,
  );
}

/**
 * A PRODUCTION BUILD WITH NO API IS A BUILD FAILURE, NOT A QUIET DEMO.
 *
 * `apiOrigin` already fails the build on a MALFORMED value. Absent was the hole: it returned
 * `null`, {@link API_BASE_VAR} was never defined, no rewrite was emitted, and the build went
 * green. What shipped then was not a broken-looking app — it was a plausible one. With no
 * `NEXT_PUBLIC_API_BASE`:
 *
 *  · `app/shell/engine-config.ts` used to hand a signed-in account the `FixturesAdapter`,
 *    rendering Mila's fictional mailbox in the live chrome with no demo ribbon (that half is
 *    now `EngineUnarmedError`, the second ring);
 *  · `middleware.ts` cannot validate a session without `TF_API_ORIGIN`, so every customer
 *    with a valid cookie is served the marketing page and looks logged out;
 *  · `/api/*` resolves to nothing, so no sign-in, no mailbox and no sync is possible at all.
 *
 * Three different silent failures, one missing variable, and a deploy summary that says
 * "Ready". So the variable is REQUIRED wherever it matters, and "wherever it matters" is
 * named precisely rather than guessed:
 *
 *  · `VERCEL_ENV === "production"` — ohmail.app. Unarmed here is the outage above. THROW.
 *  · Preview and development — legitimately unarmed. A preview builds the marketing site
 *    from a branch with no secrets, and `session-gate.ts` already answers "marketing" for
 *    every request on an origin-less deployment, so nothing there can pretend to be a
 *    mailbox. Allowed.
 *  · An explicit `NEXT_PUBLIC_DEMO` build — the Stage-1 shape and the desktop preview: a
 *    bundle whose ENTIRE job is the fixture world. That is a deliberate answer to "which
 *    mode?", which is exactly what a missing variable is not. Allowed.
 *
 * The `NEXT_PUBLIC_DEMO` test is duplicated from `app/demo-mode.ts`'s `isDemoBuild` because
 * this config cannot import TypeScript — the same constraint that makes the CSP live in two
 * files. A drift guard reads both and fails if they ever disagree.
 *
 * @param {string | null} origin  the validated {@link API_ORIGIN_VAR}, or null when unset
 * @param {Record<string, string | undefined>} env
 */
export function assertApiArmed(origin, env) {
  if (origin !== null) return;
  // The self-host build is armed WITHOUT an origin by design: the reverse proxy owns the
  // split, and `NEXT_PUBLIC_API_BASE` is set by the flavor branch below. None of the three
  // silent failures this assertion exists for can occur — the base is defined and `/api`
  // resolves through the proxy.
  if (selfHostFlavor(env)) return;
  const demo = (env.NEXT_PUBLIC_DEMO ?? "").trim().toLowerCase();
  if (demo === "1" || demo === "true") return;
  if ((env.VERCEL_ENV ?? "").trim() !== "production") return;
  throw new Error(
    `${API_ORIGIN_VAR} is required for a production build. Without it this bundle has no ` +
      `API: sessions cannot be validated, /api/* resolves to nothing, and no mailbox can be ` +
      `reached — a deployment that looks like it works. Set ${API_ORIGIN_VAR} to one of ` +
      `${ALLOWED_API_ORIGINS.join(", ")}, or set NEXT_PUBLIC_DEMO=1 to build the demo on purpose.`,
  );
}

/**
 * THE LANDING ZONE'S REFUSALS (`landing-zone.mjs`). A self-host build has no website to route to; a
 * SET zone that is unlisted or malformed is a typo or a repoint, and the message names the permitted
 * set, never the value; a loopback zone is for development, and a production build holding one would
 * fail every anonymous `/`; a measurement id beside a zone gives the website two owners of its tag;
 * and a production tree without the in-app website answers 404 on `/` unless the zone is armed (a
 * self-host build is the exception: `/` is the app, and it has no zone to arm). While the in-app
 * website exists, an unarmed production build serves it exactly as before.
 *
 * @param {string} rawZone the trimmed {@link ZONE_VAR}, or ""
 * @param {string | null} zone what `resolveLandingZone` made of it
 * @param {Record<string, string | undefined>} env
 * @param {{ selfhost: boolean, inAppMarketing: boolean, gaId: string | null }} build
 */
export function assertLandingZone(rawZone, zone, env, { selfhost, inAppMarketing, gaId }) {
  const bypass = (env[ZONE_BYPASS_VAR] ?? "").trim();
  if (selfhost && (rawZone !== "" || bypass !== "")) {
    throw new Error(
      `${ZONE_VAR} and ${ZONE_BYPASS_VAR} must not be set on a ${FLAVOR_VAR}=selfhost build — ` +
        "an operator's install has no website to route to",
    );
  }
  if (rawZone !== "" && zone === null) {
    throw new Error(
      `${ZONE_VAR} must be one of ${ALLOWED_LANDING_ZONES.join(", ")} (or a loopback origin for development)`,
    );
  }
  const production = (env.VERCEL_ENV ?? "").trim() === "production";
  if (production && zone !== null && !ALLOWED_LANDING_ZONES.includes(zone)) {
    throw new Error(
      `${ZONE_VAR} must be one of ${ALLOWED_LANDING_ZONES.join(", ")} on a production build — ` +
        "a loopback zone is for development",
    );
  }
  if (gaId !== null && zone !== null) {
    throw new Error(
      `${GA_ID_VAR} must not be set beside ${ZONE_VAR} — the website's measurement id belongs to the landing project`,
    );
  }
  if (!selfhost && production && !inAppMarketing && armedZone(zone, bypass) === null) {
    throw new Error(
      `${ZONE_VAR} and ${ZONE_BYPASS_VAR} are required for a production build of a tree without the ` +
        "in-app website — without them / answers 404",
    );
  }
}

/**
 * THE SECURITY RESPONSE HEADERS.
 *
 * This origin shipped none. The staff console's config — holding strictly
 * less — shipped four, and the asymmetry was backwards: the single-origin merge made `ohmail.app` the one origin
 * carrying the session cookie, the JS-readable `tf_csrf`, the WebAuthn credentials, the
 * IndexedDB mail mirror AND the marketing/demo code, which is exactly the situation
 * `packages/services/src/auth/origins.ts` describes as having no origin-layer protection
 * left. A CSP is what is left.
 *
 * The policy itself, the reasoning for every directive, and the honest account of why
 * `script-src` keeps `'unsafe-inline'` on the STATIC surfaces all live in
 * `app/security-headers.ts`. It is spelled again here because `next.config.mjs` cannot
 * import TypeScript; a drift guard reads both files and fails on any disagreement.
 *
 * ── TWO RULES, AND THE ORDER IS NOT THE POINT — THE EXCLUSION IS ────────────────────────
 *
 * Multiple `Content-Security-Policy` headers are not "last one wins": a browser enforces
 * ALL of them, so the effective policy is their intersection. A blanket rule plus a `/demo`
 * override would therefore give that route BOTH `frame-ancestors 'none'` and
 * `frame-ancestors 'self'` — intersection `'none'` — and the landing's centrepiece would
 * render as a blank frame. So the general rule EXCLUDES `/demo` by negative lookahead
 * rather than being overridden, and the proxy guard asserts each path carries exactly
 * one CSP header.
 *
 * The demo is the REAL mail client in demo mode (`app/(product)/demo/page.tsx`) — the same
 * bundle as the app, on the FixturesAdapter's fictional mailbox — served same-origin and
 * framed by the marketing page (`components/DemoSection.tsx`), which reads into the frame to
 * measure its annotations. So it cannot be sealed the way a static document could: it needs
 * the baseline bundle policy to run at all. What it does NOT need is to be framable from
 * anywhere but here, or to be reachable while carrying a live session — it carries none. Its
 * one relaxation off the baseline is `frame-ancestors 'self'`; see {@link DEMO_CSP}.
 */
const SHARED_CSP = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  "connect-src 'self'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "style-src 'self' 'unsafe-inline'",
  "frame-src 'self'",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "media-src 'self'",
  "upgrade-insecure-requests",
];

/** Must equal `BASELINE_CSP` in `app/security-headers.ts`. */
const BASELINE_CSP = [...SHARED_CSP, "script-src 'self' 'unsafe-inline'"].join("; ");

/**
 * The DEMO ROUTE's policy — the real mail client in demo mode, framed by the marketing page.
 *
 * It is the baseline bundle policy in every directive EXCEPT `frame-ancestors`, relaxed from
 * `'none'` to `'self'`: this surface holds no session and no action to clickjack (it reads no
 * cookie, and its FixturesAdapter reaches no network), so letting THIS origin frame it in the
 * landing's iframe costs nothing — while the live app at `/` keeps `'none'`. Everything else
 * is the baseline, so the shipped Next bundle runs here unchanged: `'self'` scripts for the
 * `/_next` chunks, `'unsafe-inline'` for the RSC bootstrap and the theme-boot block this route
 * carries with no nonce (middleware does not run on it).
 */
const DEMO_CSP = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'self'",
  "form-action 'self'",
  "connect-src 'self'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "style-src 'self' 'unsafe-inline'",
  "frame-src 'self'",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "media-src 'self'",
  "upgrade-insecure-requests",
  "script-src 'self' 'unsafe-inline'",
].join("; ");

const STATIC_SECURITY_HEADERS = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
];

/**
 * The zone's paths as alternatives inside a header `source` group, which path-to-regexp hands to
 * RegExp as written: the exact paths without their leading slash (`/` is the empty alternative),
 * escaped, and the two prefixes without their `/:path*`.
 */
const asPattern = (/** @type {string} */ p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const ZONE_EXACT_SOURCE = ZONE_PATHS.filter((p) => !p.endsWith("/:path*"))
  .map((p) => asPattern(p.slice(1))).join("|");
const ZONE_PREFIX_SOURCE = ZONE_PATHS.filter((p) => p.endsWith("/:path*"))
  .map((p) => asPattern(p.slice(1, -"/:path*".length))).join("|");

/**
 * The vendored pdf.js worker, named by the first 16 hex of its SHA-256 (`AttachmentPreview.tsx` asks for it): the one
 * file this program serves with a year's life, by its exact name. A recopied worker is a new name, so a browser never
 * holds old bytes under it. Every other rule still reaches it; this one adds the life alone.
 */
const PDF_WORKER_RULE = {
  source: "/pdf.worker.0613f41490dd6aac.min.mjs",
  headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
};

const PDF_FRAME_RULE = {
  source: PDF_FRAME_PATH,
  headers: [
    { key: "Content-Security-Policy", value: PDF_FRAME_CSP },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "no-referrer" },
  ],
};

/**
 * The header rules, for a build with or without a website measurement id (`analytics.mjs`).
 * Without one they are exactly the two rules every build had. With one, the website's documents
 * (`MARKETING_PATHS`) get the baseline plus the Google sources, and the blanket rule EXCLUDES them
 * by lookahead for the `/demo` reason above: two CSP headers intersect. Every other path, the
 * branded 404 included, keeps the baseline; credential pages are re-set by middleware as before.
 * With an ARMED landing zone the zone's paths (`ZONE_PATHS`) get the three static headers and no
 * policy from here — the website sends its own, Google's sources included, and a second would
 * intersect with it — while every other path keeps exactly the rule it has unarmed. A storage
 * upload source (`staging-origin.mjs`) joins `connect-src` in every policy here but the demo's.
 *
 * @param {string | null} gaId
 * @param {string | null} [zone] the armed zone (`armedZone` in `landing-zone.mjs`), or null
 * @param {string | null} [staging] the upload source (`stagingUploadSource`), or null
 */
export function headerRules(gaId, zone = null, staging = null) {
  const baseline = withStaging(BASELINE_CSP, staging);
  const demo = {
    // FIRST and EXCLUSIVE — see the note above SHARED_CSP. The demo is the real mail
    // client in demo mode (`app/(product)/demo/page.tsx`), framed same-origin by the
    // landing, so it needs the baseline bundle policy with framing relaxed to `'self'`.
    // The `/((?!demo)(?!pdf-preview\\.html$).*)` rule below excludes it by negative lookahead so it never also
    // receives the blanket `frame-ancestors 'none'` header — two CSP headers intersect,
    // they do not override, and the intersection would be `'none'` and a blank frame.
    source: "/demo",
    headers: [
      { key: "Content-Security-Policy", value: DEMO_CSP },
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "X-Frame-Options", value: "SAMEORIGIN" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    ],
  };
  if (zone !== null) {
    return [
      demo,
      {
        // Every path but the demo and the zone's, which the blanket policy would intersect with.
        source: `/((?!demo)(?!pdf-preview\\.html$)(?!(?:${ZONE_EXACT_SOURCE})$)(?!(?:${ZONE_PREFIX_SOURCE})/).*)`,
        headers: [
          { key: "Content-Security-Policy", value: baseline },
          ...STATIC_SECURITY_HEADERS,
        ],
      },
      {
        // The zone's paths: no policy, the three static headers (a signed-in `/` is the app).
        source: `/((?:${ZONE_EXACT_SOURCE})|(?:${ZONE_PREFIX_SOURCE})/.*)`,
        headers: [...STATIC_SECURITY_HEADERS],
      },
      PDF_WORKER_RULE,
      PDF_FRAME_RULE,
    ];
  }
  if (gaId === null) {
    return [
      demo,
      {
        // Everything else, including `/`. The negative lookahead keeps the blanket policy
        // off `/demo` — the one path in the deployment that may be framed by this origin.
        source: "/((?!demo)(?!pdf-preview\\.html$).*)",
        headers: [
          { key: "Content-Security-Policy", value: baseline },
          ...STATIC_SECURITY_HEADERS,
        ],
      },
      PDF_WORKER_RULE,
      PDF_FRAME_RULE,
    ];
  }
  const site = MARKETING_PATHS.map((p) => p.slice(1)).join("|");
  return [
    demo,
    ...MARKETING_PATHS.map((source) => ({
      source,
      headers: [
        { key: "Content-Security-Policy", value: withAnalytics(baseline) },
        ...STATIC_SECURITY_HEADERS,
      ],
    })),
    {
      source: `/((?!demo)(?!pdf-preview\\.html$)(?!(?:${site})$).*)`,
      headers: [
        { key: "Content-Security-Policy", value: baseline },
        ...STATIC_SECURITY_HEADERS,
      ],
    },
    PDF_WORKER_RULE,
    PDF_FRAME_RULE,
  ];
}

/**
 * THE GITHUB STAR COUNT, FETCHED ONCE PER BUILD.
 *
 * The landing's nav renders a link to the public repository with its star count. That
 * number cannot come from the page: the marketing surface loads nothing off-origin — no
 * badge script, no client fetch — and the no-third-party guard enforces it. So the
 * count is read HERE, at config time, from GitHub's public repos endpoint (no auth for a
 * public repo), and inlined as {@link GITHUB_STARS_VAR}. As fresh as the last deploy,
 * which is what every README badge is anyway.
 *
 * ── THE FAILURE MODE IS A DECISION, NOT AN ACCIDENT ─────────────────────────────────
 *
 * A build must never die on a GitHub hiccup — the deploy's job is the mail product, not
 * the badge. On any failure (timeout, rate limit, offline build machine, a response with
 * no usable number) the count falls back to {@link LAST_KNOWN_STARS}, a hand-recorded
 * last-known value — slightly stale beats absent, and the Nav's own fallback (no number
 * at all, via `starLabel` → null) remains for a value that cannot be parsed. Update the
 * constant when it drifts far enough to notice; never make it load-bearing.
 *
 * Lives inside the async default export, NOT at module top level: the test suite imports
 * this module for its named exports, and a top-level fetch would put the network under
 * every one of those imports.
 */
export const GITHUB_STARS_VAR = "NEXT_PUBLIC_GITHUB_STARS";

/** GitHub's public repo endpoint; `stargazers_count` needs no auth on a public repo. */
export const GITHUB_REPO_API = "https://api.github.com/repos/trafficflowhq/ohmail";

/** Last-known count, recorded by hand when the wiring landed (2026-08-15). */
const LAST_KNOWN_STARS = 1;

/** @param {typeof fetch} fetcher injectable for the test next door */
export async function githubStars(fetcher = fetch) {
  try {
    const res = await fetcher(GITHUB_REPO_API, {
      headers: { accept: "application/vnd.github+json", "user-agent": "ohmail-build" },
      signal: AbortSignal.timeout(3500),
    });
    if (!res.ok) throw new Error(`github answered ${res.status}`);
    const body = await res.json();
    const n = body?.stargazers_count;
    if (typeof n !== "number" || !Number.isFinite(n) || n < 0) {
      throw new Error("no usable stargazers_count");
    }
    return n;
  } catch {
    return LAST_KNOWN_STARS;
  }
}

// Validate at startup. The dynamic product layout reads the switch at render time.
const webStart = process.env.TF_WEB_BOOTSTRAP;
if (webStart?.trim() && webStart !== "0" && webStart !== "1") {
  throw new Error("TF_WEB_BOOTSTRAP must be 1, 0 or unset");
}
const selfhost = selfHostFlavor(process.env);
if (selfhost && (process.env[API_ORIGIN_VAR] ?? "").trim() !== "") {
  // Two owners of the origin split at once: the flavor hands it to the reverse proxy, the
  // variable would hand it to this app's rewrite. Refuse rather than pick.
  throw new Error(
    `${API_ORIGIN_VAR} must not be set on a ${FLAVOR_VAR}=selfhost build — the reverse proxy owns the /api split there`,
  );
}
const origin = selfhost ? null : apiOrigin(process.env[API_ORIGIN_VAR]);
assertApiArmed(origin, process.env);
assertApiBaseNotOverridden(process.env[API_BASE_VAR], origin, selfhost);
assertPublicFlavorNotOverridden(process.env[PUBLIC_FLAVOR_VAR], selfhost);
// The landing zone, read once at config time: the refusals, and the zone the header rules arm on.
const rawZone = (process.env[ZONE_VAR] ?? "").trim();
const zone = selfhost ? null : resolveLandingZone(rawZone);
const gaId = assertMeasurementId(process.env);
const inAppMarketing = existsSync(fileURLToPath(new URL("./app/(marketing)/page.tsx", import.meta.url)));
assertLandingZone(rawZone, zone, process.env, { selfhost, inAppMarketing, gaId });
const headerZone = armedZone(zone, (process.env[ZONE_BYPASS_VAR] ?? "").trim());
// The storage project staged uploads go to (`staging-origin.mjs`), refused when malformed or on a self-host build.
const stagingOrigin = assertStagingOrigin(process.env, { selfhost });

/** @type {import('next').NextConfig} */
const nextConfig = {
  // @trafficflow/core is here for its dependency-free SOURCE subpaths and nothing else — today
  // `@trafficflow/core/ics` (read directly by this app), `@trafficflow/core/reply-subject`
  // (reached through `@ohmail/client-engine`'s `mutations.ts`, which is transpiled beside it)
  // and `@trafficflow/core/search-rank` (read directly by `app/views/SearchView.tsx`, which
  // applies the same tier rule to the MERGED list that each door applies to its own half).
  // All resolve through core's own exports map; none needs a webpack alias, because unlike the
  // desktop's published mirror this tree always has the workspace link.
  //
  // The barrel and every other subpath stay node-only (mailparser, node:crypto) and must never be
  // imported from this app — `MessageBody.tsx` documents that boundary.
  transpilePackages: ["@ohmail/ui", "@ohmail/tokens", "@ohmail/testing", "@ohmail/client-engine", "@ohmail/app-logic", "@ohmail/letter-body", "@ohmail/app", "@trafficflow/core"],

  // The one linter of this tree is `node tools/check.mjs`, with its baseline; the build checks the types only.
  eslint: { ignoreDuringBuilds: true },
  // The app without its tests, which the host never gets. With them the program is three times as large and stops at the
  // heap a builder gives Node; the typecheck job checks them.
  typescript: { tsconfigPath: "tsconfig.build.json" },

  // `NEXT_PUBLIC_API_BASE` is DERIVED, never set by hand. The topology wants the browser to call
  // `/api`, which is only true when the rewrite that backs `/api` exists; two independent
  // variables could disagree, and the failure mode of disagreeing (an app fetching `/api`
  // with nothing behind it) is a silently dead client. Omitting the key is NOT enough to
  // make that true — Next inlines any `NEXT_PUBLIC_*` it finds in the environment — so
  // `assertApiBaseNotOverridden` above turns a second, externally supplied value into a
  // build failure. THAT is what makes "one variable cannot disagree with itself" a fact
  // rather than a description. `?demo=1` ignores all of it — the FixturesAdapter has no
  // network at all, which is what keeps the demo working before the DNS
  // flip and after.
  //
  // The build identity, for the (i) panel. DERIVED like the API base and for the same
  // reason: `TF_BUILD_VERSION` and `VERCEL_GIT_COMMIT_SHA` already exist and already mean
  // this (`apps/api-vercel/src/config.ts` reads the same pair for `/health`), so a
  // hand-set third variable could only ever disagree with them. The update check uses
  // the release digest independently of the label shown in About.
  // Absent in development, where "dev" is the true answer.
  //
  // The RELEASE VERSION is derived too, and from the strongest source of the three: the
  // workspace's own `package.json`, read here at config time. It is deliberately NOT
  // `process.env.NEXT_PUBLIC_APP_VERSION` with a fallback — see `appVersion` for why a `?? "dev"`
  // is a wrong number shown to a customer rather than a missing one.
  env: {
    // Armed by EITHER arming path: the managed rewrite origin, or the self-host flavor whose
    // proxy serves `/api` without a rewrite here. See `selfHostFlavor`.
    ...(origin || selfhost ? { [API_BASE_VAR]: API_BASE } : {}),
    // The flavor, inlined for the two consumers that must branch on it at COMPILE time: the
    // middleware's session gate (which variable may name the API, and whether an anonymous `/`
    // asks the server about first-run) and `app/hello.ts` (whether product screens consult
    // `/hello` at all). Inlining is the security property, not a convenience — on the managed
    // build the constant is absent and every self-host branch is unreachable regardless of the
    // runtime environment, which is the same reasoning as the compiled rewrite allow-list.
    ...(selfhost ? { [PUBLIC_FLAVOR_VAR]: "selfhost" } : {}),
    // Compile platform trust from the build environment. Middleware reads the signing secret at runtime.
    OHMAIL_WEB_PLATFORM: process.env.VERCEL === "1" ? "vercel" : "",
    // Always emitted, "" when unarmed, so the client and the middleware compile it and never read
    // it at runtime: a dashboard edit without a rebuild cannot widen the policy middleware sends.
    [STAGING_ORIGIN_VAR]: stagingOrigin ?? "",
    [BUILD_VAR]: buildIdentity(process.env),
    [RELEASE_DIGEST_VAR]: releaseDigest(process.env),
    [VERSION_VAR]: appVersion(),
  },

  async headers() {
    return [
      ...headerRules(gaId, headerZone, stagingUploadSource(stagingOrigin)),
      { source: "/sw.js", headers: [{ key: "Cache-Control", value: "no-cache" }] },
    ];
  },

  async rewrites() {
    // Dormant until armed. Emitting a rewrite to a hostname that does not resolve yet would
    // point production at a dead host — worse than having no API at all, because the demo
    // gate stays honest while `NEXT_PUBLIC_API_BASE` is absent.
    //
    // On a self-host build `origin` is null BY CONSTRUCTION (the flavor refuses the variable),
    // so this same branch is the flavor's `rewrites() === []` contract: the reverse proxy in
    // front of this container owns the split. Asserted in test/selfhost-flavor.test.ts.
    //
    // Every entry comes from `routes.mjs` and nothing is added here: a rewrite spelled in this
    // file would be the fourth enumeration that went stale when the Flathub route landed.
    return rewritesFor(origin);
  },

  webpack: (config) => {
    config.module.rules.push({
      test: fileURLToPath(new URL("./messages/de.json", import.meta.url)),
      loader: fileURLToPath(new URL("./i18n/complete-catalog.mjs", import.meta.url)),
    });
    // NodeNext TS packages use .js import specifiers on TS sources — map them for webpack.
    config.resolve.extensionAlias = { ".js": [".ts", ".tsx", ".js"], ".jsx": [".tsx", ".jsx"] };
    // The workspace packages from SOURCE on every compiler: their exports name the compiled twin
    // under `node`, which the server compiler matches, and no build of this app runs `tsc` first.
    config.resolve.conditionNames = ["ohmail-source", ...(config.resolve.conditionNames ?? ["..."])];
    return config;
  },
};

const configured = withNextIntl(nextConfig);

/**
 * Async on purpose: the one thing that happens here beyond the object above is the
 * build-time star fetch, and Next only calls this when it actually builds or serves —
 * a test importing the named exports never triggers it.
 *
 * A value already present in the environment wins over the fetch. That is one seam with
 * two users: a build environment can pin the count (and skip the network entirely), and
 * the hermetic config tests evaluate this function without ever
 * touching GitHub. Unlike {@link API_BASE_VAR} this is NOT a security surface — the worst
 * a supplied value can do is show a wrong star count, and `starLabel` refuses anything
 * that does not parse as a number.
 */
/*
 * There was a second build-time fetch here — the newest `android-v*` tag, inlined for the
 * download section's Android button. It is gone: the APK is an asset of the stable release
 * now, so the button links it through `latest` like every other download and no build has
 * to know a version. `app/(marketing)/downloads.ts` carries the reasoning.
 */
/**
 * pdf.js's standard font data, served from `public/pdfjs/standard_fonts/` (the PDF preview's
 * `STANDARD_FONTS`): copied from the installed pdfjs-dist, licences included, when the app builds or
 * serves. Copied rather than committed: the fonts are binaries the public tree does not carry.
 */
export function copyStandardFonts(to = fileURLToPath(new URL("./public/pdfjs/standard_fonts/", import.meta.url))) {
  const from = join(dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json")), "standard_fonts");
  mkdirSync(to, { recursive: true });
  for (const name of readdirSync(from)) copyFileSync(join(from, name), join(to, name));
}

/** The mail frame's two app faces, copied from the generated token font list at build time. */
const BRAND_FONT_FILES = [
  "bricolage-latin.woff2", "bricolage-latin-ext.woff2", "hanken-latin.woff2", "hanken-latin-ext.woff2",
];

export function copyBrandFonts(to = fileURLToPath(new URL("./public/brand/fonts/", import.meta.url))) {
  const from = fileURLToPath(new URL("../../packages/tokens/fonts/", import.meta.url));
  mkdirSync(to, { recursive: true });
  for (const name of BRAND_FONT_FILES) copyFileSync(join(from, name), join(to, name));
}

export default async function config() {
  copyStandardFonts();
  copyBrandFonts();
  const pdfjsRoot = dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));
  writeFileSync(new URL(`./public${PDF_FRAME_PATH}`, import.meta.url), buildPdfFrame(pdfjsRoot));
  const provided = (process.env[GITHUB_STARS_VAR] ?? "").trim();
  const stars = provided !== "" ? provided : String(await githubStars());
  return {
    ...configured,
    env: { ...configured.env, [GITHUB_STARS_VAR]: stars },
  };
}
