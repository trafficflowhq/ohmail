import type {
  AdminDb, AuthService, ProposalsService, WaitlistService,
} from "@trafficflow/services";
import type {
  AlertHeartbeat, AlertSink, AlertThresholds, EvaluateOptions, MsOAuthBootstrap,
} from "@trafficflow/db/cloud";
import type { FetchLike, MicrosoftDeviceClient } from "@trafficflow/core";
import type { Tx } from "@trafficflow/db";
import type { MailDnsResolver } from "./mailbox-discovery.js";
import type { StaffSigningKey } from "./staff-assertion.js";

/**
 * The hosted half of the dependency surface, declared where only a hosted build will see it.
 * `deps.ts` describes what any host of this route table must supply; the members here exist
 * only where there are accounts to administer and a pager to answer. Declared here and merged
 * into the interfaces next door so the file every host compiles does not name modules a
 * public checkout cannot resolve. Nothing changes for the hosted deployment (the barrel names
 * this module), and absence stays safe — each member is optional and absence selects the
 * refusing branch. A local build never loads this module, so its `ApiDeps` genuinely has no
 * operator connection; code assuming otherwise fails to compile.
 */
declare module "./deps.js" {
  interface ApiServices {
    /* `auth` MOVED to `deps.ts` (Phase 3), retyped as the carved `SessionLifecycle` the
     * ceremony's `AuthService` extends: the local engine now fills the member too — a bare
     * lifecycle over its own store, for the desktop-as-host pairing surface — so the
     * declaration had to live where every host compiles. The hosted compositions still put a
     * full `AuthService` there, and `routes/shared-cloud.ts#auth` is the ONE place the wider
     * type is recovered for the twenty ceremony routes. */
    /**
     * OPTIONAL, in the same grammar as `auth` above. The proposer READS a mailbox and asks a model
     * what workflow the user keeps performing by hand, so a host with no model configured can never
     * produce one. The LOCAL engine is exactly that host: routing there is rules-only, and
     * `GET /workflows/proposals` answers "not configured" rather than an empty list that would imply
     * the question had been asked and answered "none".
     */
    proposals?: ProposalsService;
    // The funnel: `POST /waitlist` and the operator invite mint (the mint has
    // no route; it is an operator action). OPTIONAL, and for the same reason: a host that
    // does not serve the landing's signup answers 503 `waitlist_unconfigured` rather than
    // 500ing. It needs no configuration of its own — the MAILER inside it is what may be
    // absent, and `WaitlistService` handles that by recording the row and reporting
    // `mailed: false`, so `apps/api-vercel` builds one unconditionally.
    waitlist?: WaitlistService;
  }
  interface ApiDeps {
    /**
     * Deployment config for `GET /internal/alerts`. ABSENT ⇒ the route answers 404 and
     * this host has no alerting surface at all, which is the correct default: a deployment
     * that has not configured a shared secret must not expose an unauthenticated endpoint
     * that runs four aggregate queries and can send mail.
     */
    alerts?: AlertsConfig;
    /**
     * Deployment config for the `/admin/*` routes. ABSENT ⇒ every one
     * of them answers **404** and this host has no admin surface, which is the only safe
     * default: these endpoints project every account on the platform, and a deployment that has
     * configured no secret must not advertise an endpoint whose authentication is an empty
     * string.
     */
    admin?: AdminConfig;
    /**
     * The content-blind connection every staff surface reads on — staff tooling must be
     * structurally unable to read mail content, not merely trusted not to. A factory, not a
     * handle: minting one is an `await` (`adminDbFor` requires `SELECT subject FROM messages
     * WHERE false` to raise 42501 before branding it), cached per cold instance. Absent ⇒
     * `/admin/*` answers 404 and `/internal/alerts*` answers 503 `alerts_db_unarmed` unless the
     * host composed its own pass handle (`AlertsConfig.db`, the self-host server only) —
     * different on purpose: an unarmed console is intentionally absent, a configured pager
     * that cannot reach its database is broken. Deliberately no fallback to
     * {@link ApiDeps.db} — that handle can read every account's mail. A rejected promise ⇒ 503.
     */
    adminDb?: (() => Promise<AdminDb>) & { readonly readConcurrency?: number };
    /**
     * The env bootstrap for the Microsoft application registration, resolved by the host and
     * passed in. Absent ⇒ no env fallback: the `oauth_provider_config` row is the only source
     * and a deployment with neither answers "not configured" rather than throwing. Not read
     * from `process.env` in the route, for {@link AdminConfig}'s reason. The accepted
     * variable names — `MICROSOFT_*` aliases included — live in `msOAuthEnv`
     * (`packages/db/src/oauth-config.ts`), called by this host and the worker, so the two
     * cannot accept different sets. The client secret is in here: never logged (`log.ts`
     * redacts on the `secret` substring); the admin console reads `secretSet` and nothing else.
     */
    msOAuth?: MsOAuthBootstrap;
    /**
     * The public client the device-code flow runs as — a separate registration, absent on
     * every composition that does not mount the device routes. Not a fallback for
     * {@link msOAuth} and never resolved from it: a confidential application's client id is
     * refused outright on the device grant (`unauthorized_client` — that grant carries no
     * secret), so an operator's confidential registration has not thereby armed this door.
     * No secret field: a public registration has none and `clientAuthFields` refuses one.
     * Absent ⇒ the device door is dark: `GET …/availability` reports `device: false` and the
     * two device routes answer 503 with the reason named.
     */
    msDevice?: MicrosoftDeviceClient;
    /**
     * Google's mailbox sign-in, on the managed host alone: the Google client (the calendar's
     * registration, the same `OHCAL_GOOGLE_CLIENT_*` pair) and the exact callback registered for it.
     * `onboarding` is the switch that offers the sign-in (`OHMAIL_GOOGLE_MAIL=1`); without it the
     * availability read says no and the start answers 503, while a connected mailbox's sign-in still
     * completes and its removal still ends the grant. ABSENT ⇒ none of it. The secret is never logged.
     */
    googleMail?: {
      readonly clientId: string; readonly clientSecret: string; readonly redirectUri: string; readonly onboarding: boolean;
      /**
       * How many Google users this client may still be granted by, over its whole life: the cap
       * Google sets on a project not verified for Gmail's scope. The managed host sets it; absent ⇒
       * no count (an operator's own project, whose limit Google keeps).
       */
      readonly seatCap?: number;
    };
    /**
     * The BROWSER ORIGIN this deployment's app is served from, for the one route that has to build
     * an absolute redirect the browser will follow (the OAuth bounce). Absent ⇒ it falls back to
     * `defaultOrigin(authConfig)`, which is the same value and is already validated at boot; the
     * field exists so a host that serves its app somewhere other than its first WebAuthn origin can
     * say so, and so no route ever derives an origin from the REQUEST.
     */
    appOrigin?: string;
    /**
     * How this host reaches Microsoft's token endpoint — an injected port, exactly as
     * `RemoteFetch`, `HostResolver`, `OneClickPost` and `DraftPort` are: the suite performs
     * zero external requests by design, and a guard whose result comes from "that hostname
     * does not resolve in CI" gets its exit code from the harness rather than reality.
     * Absent ⇒ `globalThis.fetch`, which every deployment uses. A test injects a fake token
     * endpoint and drives the arms that matter: a rotated refresh token, `invalid_client`,
     * a 5xx, an `id_token` with no address claim, a grant with no `offline_access`.
     */
    oauthFetch?: FetchLike;
    /**
     * The DNS `POST /mailboxes/discover` asks: MX, SRV, and the addresses of an SRV target. A
     * port for `HostResolver`'s reason, never a default. Absent ⇒ that route answers 503.
     */
    mailDns?: MailDnsResolver;
  }
}


/**
 * What the `/admin/*` routes need. Built by the host from its environment, never read
 * from `process.env` inside a route. One secret: the caller is the admin console's own
 * server-side proxy — not a browser, not a person — so the secret never leaves the two
 * deployments that hold it. What it does not buy is an identity: no per-person revocation, no
 * actor to record — which is why this surface ships the reads and no write (a write needs a
 * name for the `audit_log` row). It must differ from {@link AlertsConfig.secret}: sharing
 * them would mean rotating the pager revokes staff access and vice versa.
 */
export interface AdminConfig {
  /**
   * The shared secret the proxy presents as `Authorization: Bearer <secret>`.
   *
   * Compared in CONSTANT TIME (`packages/api/src/secret-auth.ts`). There is no rate limit and
   * no lockout behind it, so its LENGTH is the only thing between a guesser and every
   * account's metadata — the host loader refuses anything shorter than 24 characters.
   */
  secret: string;
  /** Independent operator credential, unavailable on the console. Omit to disable second-factor resets. */
  recoverySecret?: string;
  notifyRecovery?: (to: string, at: Date) => Promise<void>;
  clientIpSecret?: string;
  /** `production` / `preview` — echoed as `OverviewSnapshot.environment`. */
  environment?: string;
  /**
   * How long a single admin read may take before the wrapper returns a bounded 503 instead of
   * riding to the platform's ~60 s gateway limit as a 504 — the shape of a real dashboard outage.
   * Defaults to `ADMIN_READ_TIMEOUT_MS` in `routes/admin.ts`; production leaves it unset. It is
   * here — a config field, not a `process.env` read in the route — so a test can drive the
   * timeout deterministically without waiting the production duration.
   */
  readTimeoutMs?: number;
  /**
   * The staff assertion signing key (`STAFF_ASSERTION_SIGNING_KEY`, `STAFF_ASSERTION_KID`),
   * parsed at boot. Absent or null ⇒ `POST /admin/staff/assertion` answers `503
   * assertion_unarmed`; there is no fallback key.
   */
  assertion?: StaffSigningKey | null;
  /**
   * The alert route's parked reader, the same instance: the board's `sync_lag` reads duty as the
   * pager does. Absent reads as unstated. The console composes no at-cap reader — a pass is
   * periodic, a console request is not — so that rule is unread here and says so.
   */
  parkedAccounts?: EvaluateOptions["parkedAccounts"];
}

/**
 * What `GET /internal/alerts` needs. Built by the HOST from its environment, never read
 * from `process.env` inside a route.
 */
export interface AlertsConfig {
  /**
   * The shared secret the scheduler presents as `Authorization: Bearer <secret>`.
   *
   * This is the whole authentication story for the endpoint, deliberately: the caller is a
   * cron, not a person, so there is no session to resolve and no user to be. It is compared
   * in CONSTANT TIME (`timingSafeEqual`) because a length-and-prefix-leaking `===` on a
   * value an attacker can retry indefinitely is exactly the shape of a recoverable secret.
   */
  secret: string;
  /**
   * The platform scheduler's own secret — Vercel's `CRON_SECRET`, presented as
   * `Authorization: Bearer <CRON_SECRET>` on every cron invocation. Accepted by
   * `GET /internal/alerts/run` only, compared with the same constant-time compare. A second
   * credential rather than pasting {@link AlertsConfig.secret} into the platform's box,
   * because the lifetimes differ: `CRON_SECRET` belongs to one deployment's scheduler, the
   * alert secret is also held by the scheduled CI workflow. Both grant the same capability,
   * so nothing is lost if an operator sets them equal. Absent ⇒ only
   * {@link AlertsConfig.secret} is accepted — correct for a host with no platform cron.
   */
  cronSecret?: string;
  /** Sinks that actually reach a human. Empty ⇒ the response reports `undeliverable: true`. */
  sinks?: readonly AlertSink[];
  environment?: string;
  /** Shards that must have a live leader. Defaults to `[0]` — the shipped configuration. */
  shards?: readonly number[];
  /** Overrides for the arch doc's thresholds. Tests use tiny values; production uses none. */
  thresholds?: Partial<AlertThresholds>;
  signalSource?: EvaluateOptions["signalSource"];
  /**
   * THE TWO POPULATIONS THE RULES CANNOT READ FROM THIS DATABASE — who is parked, and who is at
   * their storage cap. Both arrive as readers the host composes. The parked reader is the one
   * the worker's roster uses (`parkedAccountsOf`), `null` where nobody parks; absent, the pass
   * pages without claiming its stale mailboxes are on duty. `accountsAtCap` `null` states that
   * nobody is capped; absent is no reader, and the rule is unread rather than zero.
   */
  parkedAccounts?: EvaluateOptions["parkedAccounts"];
  accountsAtCap?: EvaluateOptions["accountsAtCap"];
  /** The paying accounts with a mailbox refused at sign-in, on the same terms. */
  refusedSignIns?: EvaluateOptions["refusedSignIns"];
  /**
   * The billing plane's own failures (`POST /v1/ops`), read once per pass through the host's
   * entitlements client. `null` states that this host reads no plane (a self-hosted server); absent
   * is unstated; either way the plane rules are unread, never clear. Never on {@link AdminConfig}:
   * the console is a pure read and never dials the plane.
   */
  planeOps?: EvaluateOptions["planeOps"];
  repeatMs?: number;
  /**
   * The base a drill message's ack link is built on (`POST /internal/alerts/drill`): this host's
   * own API under its validated public origin, composed by the host and never read off a request's
   * Host header. Absent: the drill route answers 503 `drill_ack_unarmed` and starts nothing.
   */
  drillAckBase?: string;
  /**
   * The handle the pass and the reads run on where the host has NO content-blind role: set by
   * `apps/server` only, never by `apps/api-vercel`. {@link ApiDeps.adminDb} wins whenever it is
   * present, so a managed host that set this by mistake still runs on the blind role. A self-host
   * has one role and it can read mail; the pass reads no content column, and the routes are
   * secret-guarded. Absent with no blind factory ⇒ the routes answer 503 `alerts_db_unarmed`.
   */
  db?: () => Promise<Tx>;
  /**
   * The arms the last-resort page goes through when the pass cannot use the database
   * (`alert-last-resort.ts`): the same arms as {@link sinks}, names and order, except that the mail
   * arm's limiter lives in memory (`dbFreeMailAlertSink`). Absent or empty: no page, as today.
   */
  lastResortSinks?: readonly AlertSink[];
  /** `TF_ALERT_HEARTBEAT_URL`, built (`alertHeartbeatFor`): pinged after every completed pass. */
  heartbeat?: AlertHeartbeat;
  /**
   * TEST SEAM: the staff handle's, the first read's and the evaluation's deadlines (the last counted
   * from the request's start). Production leaves it unset.
   */
  readDeadlinesMs?: { handle?: number; firstRead?: number; evaluate?: number };
}
