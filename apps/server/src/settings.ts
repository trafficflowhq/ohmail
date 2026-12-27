import { parseCalendarRollout, requireCalendarFixes, type CalendarRollout } from "@trafficflow/services/calendar";
import {
  resolveCloudInstallId,
  type KeyProvider, type KekEnvIdentity, type MicrosoftDeviceClient,
} from "@trafficflow/core";
import { aiProviderEnv, type AiProviderEnv } from "@trafficflow/core/ai-provider-env";
import { transactionPoolerReason } from "@trafficflow/db";
import { msOAuthEnv, pgTransportReason, type MsOAuthBootstrap } from "@trafficflow/db/cloud";
import { draftFilesTakenFor, makeAuthConfig, type AuthConfig } from "@trafficflow/services";
import { DEFAULT_SSE, type BuildIdentitySource, type SseConfig } from "@trafficflow/api";
import {
  DEFAULT_PORT, SELF_HOST_SSE, bareAddress, buildIdentityError, buildIdentityOf,
  cookieHostsFor, environmentOf, loadAlertsEnv, loadAllowances, loadKeyRing, loadMsDevice, loadOrigin,
  loadStorageConfig, loadTlsTerminator, loadTrustedProxies, loadVapidPublicKey, requireEnv, runtimeDeploymentId, trimmed,
  type AlertsEnv, type ExternalDoor, type StorageConfig,
} from "./config.js";
import { chosenFor, type Chosen } from "./differences.js";
import {
  DEFAULT_APP_URL, DEFAULT_COOKIE_HOSTS, DEFAULT_ORIGINS, DEFAULT_RP_ID, DEFAULT_SSE_ENABLED, PROD_SSE_LIFETIME_MS,
  PROD_SSE_POLL_MS, appOriginOf, assertBootstrapInvites, assertCookieHosts, assertNoAiProviderChoice,
  assertNoStaleStripeEnv, assertPooledUrl, csv, loadAdminConfig, loadAnthropicKey, loadSseListenUrl,
  loadStaffDbConfig, publicSignupCap, type AdminHostConfig, type StaffDbConfig,
} from "./settings/managed.js";
import { parseServiceAddress, type ServiceAddress } from "./settings/service-address.js";
import type { RotationProofSettings } from "./db-rotation.js";

/**
 * THE SETTINGS OF THE ONE API PROGRAM: every setting it reads, read once, typed.
 *
 * {@link loadSettings} is a pure function of an environment object and of what its door hands in.
 * It throws a message that names variables and never a value; the one capture is the key ring,
 * because `/health` must come up to name a broken one.
 *
 * A configuration says which service it is by the name that leads it: `OHMAIL_ORIGIN` is a
 * self-hosted server, `DATABASE_URL_POOLED` is the managed service. Exactly one must be set
 * ({@link managedBy}). What follows from that is never asked of the lead again: every block that
 * reads differently on the two takes its side from a line of `DIFFERENCES` (`differences.ts`).
 * No platform's own variable is read here: what a platform knows reaches this module through
 * {@link SettingsDoorInput}, from the one file that is the door to that platform.
 * `docs/one-server.md` lists every setting with what a plain server sets.
 */

export interface IngressPolicy {
  id: string;
  windowSeconds: number;
  /** The sign-in doors: password, codes, registration, reset. */
  signIn: number;
  /** A session's upkeep: renewing it, reading it, ending it. */
  session: number;
  /** The one-shot return from a provider's sign-in: the OAuth callbacks and completes. */
  oauthReturn: number;
  ordinary: number;
  expensive: number;
  health: number;
  /** The ordinary and expensive budgets of one presented credential, inside its address's. */
  credentialOrdinary: number;
  credentialExpensive: number;
}

// Per minute. The class budgets are per client address and sized for an office behind one address
// (thirty people onboarding at once); the credential budgets are one person's, sized for a first
// sync over thirty mailboxes. Bump the identity when changing these budgets so deployment
// verification can distinguish the old listener from the new one.
const DEFAULT_INGRESS_POLICY: Readonly<IngressPolicy> = {
  id: "default-v2", windowSeconds: 60, signIn: 120, session: 600, oauthReturn: 300,
  ordinary: 3000, expensive: 2400, health: 180, credentialOrdinary: 1200, credentialExpensive: 1200,
};

const INGRESS_BUDGETS = [
  "signIn", "session", "oauthReturn", "ordinary", "expensive", "health", "credentialOrdinary", "credentialExpensive",
] as const;

function ingressPolicyOf(raw: string | undefined): IngressPolicy | undefined {
  if (!raw?.trim()) return undefined;
  try {
    const policy = JSON.parse(raw) as IngressPolicy;
    if (typeof policy.id === "string" && /^[a-z0-9][a-z0-9_-]{0,47}$/.test(policy.id) &&
        Number.isInteger(policy.windowSeconds) && policy.windowSeconds >= 1 && policy.windowSeconds <= 60 &&
        INGRESS_BUDGETS.every((name) => Number.isInteger(policy[name]) && policy[name] >= 1 && policy[name] <= 100_000)) {
      return policy;
    }
  } catch {
    // The refusal names the setting and never echoes it.
  }
  throw new Error("TF_API_INGRESS_POLICY must name a policy and every request budget");
}

export interface SettingsDoorInput {
  /** A long-running process, or a function a platform starts per request. */
  door: "process" | "function";
  /** Reads the `BUILD_VERSION` file built beside the program; `""` when there is none. */
  buildVersionFile: () => string;
  /** The hosting platform's own id for this build, or null where the host has none. */
  platformBuildId: string | null;
  /**
   * The release this door's build is of (`1.0.12`), as that build wrote it in, or null where none
   * did. Not the build label: that names a commit.
   */
  release: string | null;
  /**
   * The hosting platform's label for this deployment (`""` when it gave none), or null for a host
   * that has no such label. `TF_ENV` is read before it.
   */
  environmentFallback: string | null;
  /** Whether this door holds an `/events` stream open. */
  sseHolds: boolean;
  /** The longest an `/events` stream may be set to live, or null where only this program ends one. */
  sseLifetimeMaxMs: number | null;
}

/** Mail to customers: one setting, whichever transport the configuration names. */
export interface CustomerMail {
  transport: { kind: "smtp"; url: string } | { kind: "resend"; apiKey: string };
  from: string;
  replyTo: string | null;
  /** Where a mail's links point. `allowedOrigins` null means the mail service's own list. */
  links: {
    appUrl: string; siteUrl: string; adminUrl: string | null; supportEmail: string;
    allowedOrigins: string[] | null;
  };
}

export type DatabaseSettings =
  /** The operator's own Postgres: one pool this program owns, and the server migrates it. */
  | { kind: "owned"; url: string; listenUrl: string }
  /** The managed database through its pooler; `listenUrl` is a session connection that holds the LISTEN, or null. */
  | { kind: "pooled"; url: string; listenUrl: string | null };

export interface Settings {
  door: "process" | "function";
  /**
   * THE MARKER: this configuration is the managed service's (`DATABASE_URL_POOLED` leads it). Nothing
   * branches on it but `chosenFor` (`differences.ts`): ask a line of the list instead.
   */
  managed: boolean;
  /** `TF_ENV`, else the door's label, else `production`: the first word of every alert. */
  environment: string;
  origin: {
    /** The browser origin links and redirects use; null only when `TF_APP_URL` was refused. */
    appOrigin: string | null;
    rpID: string;
    cookieHosts: string[];
    authConfig: AuthConfig;
  };
  database: DatabaseSettings;
  rotationProof?: RotationProofSettings;
  keyRing: { provider: KeyProvider; identity: KekEnvIdentity | null; error: string | null; retiredThrough: number };
  /** `release` is what `GET /hello` states, null where the door's build stated none; `version` is `/health`'s label. */
  build: { version: string; source: BuildIdentitySource; error: string | null; release: string | null };
  clientReports?: boolean;
  clientReportsPhones?: boolean;
  newDeviceMail?: boolean;
  startVeto?: string[];
  /** `OHMAIL_DRAFT_FILES`: whose drafts may put files here; `null` where it is unset, and `/hello` then names no such feature. */
  draftFiles: ((accountId: string) => boolean) | null;
  sse: SseConfig;
  bootstrap?: { off: string[] };
  customerMail: CustomerMail | null;
  storage: StorageConfig | null;
  ai:
    | { kind: "metered-anthropic"; apiKey: string }
    | { kind: "operator"; env: AiProviderEnv; timeoutMs: number | null }
    | null;
  /** The entitlements program and its bearer, as a whole, or null: nothing is metered. */
  entitlements: { address: ServiceAddress; secret: string } | null;
  alerts: (AlertsEnv & { cronSecret: string | null }) | null;
  /** The platform scheduler's credential for the scheduled routes, or null. Managed only. */
  cronSecret: string | null;
  /** The staff door: its console credential and its content-blind connection. Null on a plain server. */
  staff: {
    admin: AdminHostConfig | null; adminError: string | null;
    db: StaffDbConfig | null; dbError: string | null;
  } | null;
  msOAuth: MsOAuthBootstrap;
  msDevice: MicrosoftDeviceClient | null;
  network: {
    port: number; trustedProxies: readonly string[]; externalDoor: ExternalDoor;
    webClientIpSecret: string | null;
    previousWebClientIpSecret: string | null;
    clientIpHeader: "x-real-ip" | null;
    ingress?: IngressPolicy;
    probeAllowPrivate: boolean; pushAllowPrivate: boolean;
  };
  push: { vapidPublicKey: string | null };
  lifecycle: {
    connectReminder: "log" | "send"; connectReminderSince: string | null;
    signInMail: "off" | "log" | "send"; signInMailSince: string | null;
    connectAttempts: "off" | "record";
  };
  /** `TF_API_CLOCKS=1`: the passes a scheduler pokes run on this program's own clock. Off by default. */
  healthDetailSecret?: string | null;
  clocks: { inProcess: boolean };
  /**
   * `OHMAIL_CALENDAR=1`: this program keeps a calendar. It hands the calendar's port to the feed,
   * mounts the calendar's routes and says so on `/hello`. Off by default, and off reads exactly
   * as a server that has never heard of a calendar.
   *
   * `policy` is what a typed calendar address may name: `own-network` only on a self-hosted server
   * whose operator set `OHCAL_ALLOW_PRIVATE` to exactly `1` (the worker's own switch and rule);
   * the managed service is `cloud` whatever its environment holds. `connect` holds, for the two
   * ways that sign in at their provider, the operator's switch (`OHCAL_CONNECT_GOOGLE`,
   * `OHCAL_CONNECT_MICROSOFT`: exactly `1`) and whether that provider's client is configured.
   *
   * `notices.microsoftValidation`: whether the notice door answers Microsoft's validation call.
   * Only where Microsoft's calendars are served (`OHCAL_MICROSOFT=1`) AND a public address for
   * notices is named (`OHCAL_NOTICE_ORIGIN`, which the worker reads too and is what opens a
   * channel). Either one missing: the door echoes nothing.
   */
  calendar: {
    enabled: boolean;
    fixes?: CalendarRollout;
    capabilities?: CalendarRollout;
    policy: "cloud" | "own-network";
    connect: Record<"google" | "microsoft", { on: boolean; configured: boolean }>;
    google: { clientId: string; clientSecret: string } | null;
    notices: { microsoftValidation: boolean };
  };
  /**
   * An operator-named Photon-compatible geocoder for the calendar's place field
   * (`PLACES_SUGGEST_URL`) and its optional bearer (`PLACES_SUGGEST_TOKEN`).
   * ohmail Cloud uses its own keyed geocoder. A self-hosted server may use the public Photon
   * endpoint or its own. Null means the server offers no map suggestions.
   */
  places: { address: ServiceAddress; token: string | null } | null;
  /**
   * Gmail by "Sign in with Google": the Google client (`OHCAL_GOOGLE_CLIENT_ID` and
   * `OHCAL_GOOGLE_CLIENT_SECRET`, the calendar's registration, read whether or not the calendar is on)
   * and the switch that offers the sign-in (`OHMAIL_GOOGLE_MAIL`, exactly `1`). Only the managed
   * service arms it; `null` where the pair is not set.
   */
  googleMail: { clientId: string; clientSecret: string; onboarding: boolean } | null;
  /** Who this deployment is to a mailbox it organizes (`resolveCloudInstallId`). */
  installId: string;
}

const present = (env: NodeJS.ProcessEnv, key: string): boolean => trimmed(env, key) !== "";

/** The two names that lead a configuration. */
export const PLAIN_LEAD = "OHMAIL_ORIGIN";
export const MANAGED_LEAD = "DATABASE_URL_POOLED";

/**
 * Names reserved for the managed service, including its place suggestion settings. Beside
 * `OHMAIL_ORIGIN` each one says the configuration was meant for the managed service: read as a
 * self-hosted server it would migrate the database, meter nothing and ask no verified address.
 */
export const MANAGED_ONLY_NAMES = [
  "TF_AUTH_ORIGINS", "TF_RP_ID", "TF_COOKIE_HOSTS", "DATABASE_URL_ADMIN", "TF_ADMIN_SECRET", "CRON_SECRET", "TF_STAFF_RECOVERY_SECRET",
  "TF_PUBLIC_SIGNUP", "TF_INVITE_CODES",
] as const;

/**
 * Which service this configuration is, or a refusal. One lead, never both and never neither: a
 * configuration that lost its lead does not start as the other service, and one that carries the
 * managed service's names under the server's lead does not start as a self-hosted server.
 */
function managedBy(env: NodeJS.ProcessEnv): boolean {
  const plain = present(env, PLAIN_LEAD);
  const managed = present(env, MANAGED_LEAD);
  if (plain && managed) {
    throw new Error(
      `${PLAIN_LEAD} and ${MANAGED_LEAD} are both set: ${PLAIN_LEAD} is a self-hosted server's setting and ` +
        `${MANAGED_LEAD} the managed service's — one configuration is one of the two`,
    );
  }
  if (!plain && !managed) {
    throw new Error(
      `missing required env var ${PLAIN_LEAD} (a self-hosted server), or ${MANAGED_LEAD} (the managed service)`,
    );
  }
  const stray = plain ? MANAGED_ONLY_NAMES.filter((name) => present(env, name)) : [];
  if (stray.length > 0) {
    const many = stray.length > 1;
    throw new Error(
      `${stray.join(", ")} ${many ? "are" : "is"} set beside ${PLAIN_LEAD}: ${many ? "those are settings" : "that is a setting"} ` +
        `of the managed service, whose configuration ${MANAGED_LEAD} leads, and a self-hosted server would start with ` +
        `${many ? "them" : "it"} ignored — unset ${many ? "them" : "it"}, or lead with ${MANAGED_LEAD}`,
    );
  }
  return managed;
}

/**
 * The entitlements block, or null. The pair is one marker: `BILLING_PLANE_SECRET` present at all
 * (an emptied value included) without `ENTITLEMENTS_URL` is a managed deployment that would meter
 * nothing, and refuses; so does the address without its bearer. A self-hosted server sets neither.
 *
 * With neither, the managed service runs unmetered: every account then has unlimited mailboxes
 * and AI. That is a preview or a test, so what would cost refuses beside it: the service's own AI
 * key, and open sign-up. A deployment that lost both names does not start serving on them.
 */
function loadEntitlements(env: NodeJS.ProcessEnv, metering: Chosen["metering"]): Settings["entitlements"] {
  const raw = trimmed(env, "ENTITLEMENTS_URL");
  const secretSet = env.BILLING_PLANE_SECRET !== undefined;
  if (metering === "never") {
    if (raw !== "" || secretSet) {
      throw new Error(
        `${raw !== "" ? "ENTITLEMENTS_URL" : "BILLING_PLANE_SECRET"} is set beside ${PLAIN_LEAD}: it belongs to the ` +
          "managed service, and a self-hosted server meters nothing — unset it",
      );
    }
    return null;
  }
  if (raw === "") {
    if (secretSet) {
      throw new Error(
        "BILLING_PLANE_SECRET is set without ENTITLEMENTS_URL — a server beside the entitlements program meters " +
          "every AI action through it, and without the address would meter none: set ENTITLEMENTS_URL, or unset " +
          "BILLING_PLANE_SECRET",
      );
    }
    const costly = [
      ...(present(env, "ANTHROPIC_API_KEY") ? ["ANTHROPIC_API_KEY"] : []),
      ...(trimmed(env, "TF_PUBLIC_SIGNUP") === "1" ? ["TF_PUBLIC_SIGNUP"] : []),
    ];
    if (costly.length > 0) {
      const many = costly.length > 1;
      throw new Error(
        `${costly.join(", ")} ${many ? "are" : "is"} set without ENTITLEMENTS_URL and BILLING_PLANE_SECRET — with no ` +
          "entitlements program nothing limits an account's mailboxes or counts its AI, so the managed service " +
          `does not start with ${many ? "them" : "it"}: set the pair, or unset ${many ? "them" : "it"}`,
      );
    }
    return null;
  }
  const secret = trimmed(env, "BILLING_PLANE_SECRET");
  if (secret === "") {
    throw new Error(
      "ENTITLEMENTS_URL is set without BILLING_PLANE_SECRET, which is never a valid deployment: " +
        "the entitlements endpoints belong to that program, and its bearer is that secret.",
    );
  }
  if (secret.length < 24) throw new Error("BILLING_PLANE_SECRET must be at least 24 characters");
  return { address: parseServiceAddress("ENTITLEMENTS_URL", raw), secret };
}

/**
 * The listed origins: `TF_AUTH_ORIGINS` + `TF_RP_ID`, the compiled cookie hosts, `TF_APP_URL`, and
 * with them how later accounts arrive (the bootstrap invite set, open sign-up and its cap).
 */
function listedOrigins(env: NodeJS.ProcessEnv, environment: string, autoSuggestAtSignup: boolean): Settings["origin"] {
  const origins = csv(env.TF_AUTH_ORIGINS);
  // Read before the validator runs: each of these refuses in its own words.
  const inviteCodes = assertBootstrapInvites(env, environment);
  const cap = publicSignupCap(env);
  let authConfig: AuthConfig;
  try {
    // `makeAuthConfig` runs `assertOriginConfig`, so a bad rpID/origin pair is refused here and
    // never surprises a request.
    authConfig = makeAuthConfig({
      rpID: trimmed(env, "TF_RP_ID") || DEFAULT_RP_ID,
      origin: origins.length > 0 ? origins : DEFAULT_ORIGINS,
      inviteCodes,
      publicSignup: trimmed(env, "TF_PUBLIC_SIGNUP") === "1",
      publicSignupCap: cap,
      autoSuggestAtSignup,
    });
  } catch {
    // The validator quotes what it refused, and a value pasted here can carry a password: the
    // function door publishes a refused start on `/health`. Fixed text, as `loadOrigin` has it.
    throw new Error(
      "TF_AUTH_ORIGINS and TF_RP_ID are not usable as the auth origins: each origin must be a bare https " +
        "origin on a DNS name (or loopback http), and TF_RP_ID a bare host that every origin is, or is under",
    );
  }
  const cookieHosts = assertCookieHosts(csv(env.TF_COOKIE_HOSTS));
  return {
    // A refused TF_APP_URL is null: the OAuth bounce then falls back to the first auth origin.
    appOrigin: appOriginOf(env),
    rpID: authConfig.rpID,
    cookieHosts: cookieHosts.length > 0 ? cookieHosts : DEFAULT_COOKIE_HOSTS,
    authConfig,
  };
}

/** The one origin an operator names: its host is the passkey id and, with loopback, the only cookie host. */
function oneOrigin(env: NodeJS.ProcessEnv): Settings["origin"] {
  const { origin, rpID, authConfig } = loadOrigin(env);
  return { appOrigin: origin, rpID, cookieHosts: cookieHostsFor(origin), authConfig };
}

function ownedDatabase(env: NodeJS.ProcessEnv): DatabaseSettings {
  const url = requireEnv(env, "DATABASE_URL");
  // A transaction-mode pooler cannot hold the migrator's advisory lock or the change-wake LISTEN.
  // The reasons are static and never quote the URL.
  const reason = transactionPoolerReason(url) ?? pgTransportReason(url);
  if (reason) throw new Error(`DATABASE_URL is unusable on this host: ${reason}`);
  return { kind: "owned", url, listenUrl: url };
}

/**
 * Which build this is, and why that answer cannot be trusted, or null. The platform's id cannot
 * disagree with what runs; the file is an input to the build; `TF_BUILD_VERSION` is a label beside
 * it. The managed service refuses a production deployment that cannot say which build it is; a
 * self-hosted server reports only a label that came from the variable.
 */
function loadBuild(
  env: NodeJS.ProcessEnv, door: SettingsDoorInput, rule: Chosen["buildIdentity"], environment: string,
): Omit<Settings["build"], "release"> {
  const platform = door.platformBuildId?.trim();
  const id = platform
    ? { version: platform, source: "platform" as const }
    : buildIdentityOf(env, door.buildVersionFile);
  if (rule === "reported") return { ...id, error: buildIdentityError(id.source) };
  // A door with a platform label is production when the platform says so; one without, when the
  // operator's label does, which is `production` unless `TF_ENV` says otherwise.
  const production = door.environmentFallback === null
    ? environment === "production"
    : door.environmentFallback.trim() === "production";
  if (!production) return { ...id, error: null };
  if (id.source === "none" || id.version === "dev") {
    return {
      ...id,
      error: "no build identity: the BUILD_VERSION file is absent from this deployment and neither the " +
        "platform's build id nor TF_BUILD_VERSION is set",
    };
  }
  if (id.source === "variable") {
    return {
      ...id,
      error: "build identity came from TF_BUILD_VERSION, not from the deployment: the BUILD_VERSION file is " +
        "absent from this build, so `version` names whatever the variable was last set to and may name a " +
        "build this deployment was never built from",
    };
  }
  return { ...id, error: null };
}

function waitSetting(env: NodeJS.ProcessEnv, name: string, min: number, max: number): number | undefined {
  const word = trimmed(env, name);
  if (!word || word === "0") return undefined;
  const value = Number(word);
  if (!/^[1-9][0-9]*$/.test(word) || value < min || value > max) {
    throw new Error(name + " must be zero or a decimal integer between " + min + " and " + max);
  }
  return value;
}

/** Both hosts can share a wake. Only the managed wait path uses the numeric overrides. */
function loadSse(env: NodeJS.ProcessEnv, door: SettingsDoorInput, events: Chosen["events"], listener: boolean): SseConfig {
  const waitShared = waitSetting(env, "TF_SYNC_WAIT_SHARED", 1, 1) ? { waitShared: true } : {};
  const waitWebMaxMs = waitSetting(env, "TF_SYNC_WAIT_WEB_MAX_MS", 1_000, 100_000) ?? 24_000;
  // At most twice the default number of slots can require a simultaneous recheck.
  const waitMax = waitSetting(env, "TF_SYNC_WAIT_MAX", 1, 100);
  if (events === "always") return { ...SELF_HOST_SSE, ...waitShared, ...(door.sseHolds ? {} : { holds: false }) };
  const wait = present(env, "TF_SYNC_WAIT") ? trimmed(env, "TF_SYNC_WAIT") === "1" : listener;
  const pollMs = present(env, "TF_SSE_POLL_MS") ? Number(env.TF_SSE_POLL_MS) : PROD_SSE_POLL_MS;
  if (!Number.isInteger(pollMs) || pollMs < 1_000) throw new Error("TF_SSE_POLL_MS must be an integer >= 1000");
  const lifetimeMs = present(env, "TF_SSE_LIFETIME_MS") ? Number(env.TF_SSE_LIFETIME_MS) : PROD_SSE_LIFETIME_MS;
  const max = door.sseLifetimeMaxMs;
  if (!Number.isInteger(lifetimeMs) || lifetimeMs < 5_000 || (max !== null && lifetimeMs > max)) {
    // The ceiling matters where a platform ends the invocation: the server must end the stream first.
    throw new Error(max === null
      ? "TF_SSE_LIFETIME_MS must be an integer >= 5000"
      : `TF_SSE_LIFETIME_MS must be an integer between 5000 and ${max}`);
  }
  return {
    ...DEFAULT_SSE, pollMs, lifetimeMs, ...waitShared,
    ...(waitWebMaxMs !== 24_000 ? { waitWebMaxMs } : {}),
    ...(waitMax !== undefined ? { waitMax } : {}),
    enabled: trimmed(env, "TF_SSE") === "1" ? true : DEFAULT_SSE_ENABLED,
    holds: door.sseHolds,
    ...(door.door === "process" && door.sseHolds && wait ? { wait: true } : {}),
  };
}

/**
 * Mail to customers: `SMTP_URL` or `RESEND_API_KEY`, with `MAIL_FROM`. Neither is no mailer, which
 * is a working configuration; half a block, or both transports, refuses.
 */
function loadCustomerMail(env: NodeJS.ProcessEnv, theOrigin: string | null): CustomerMail | null {
  const smtpUrl = trimmed(env, "SMTP_URL");
  const resendKey = trimmed(env, "RESEND_API_KEY");
  const from = trimmed(env, "MAIL_FROM");
  if (smtpUrl !== "" && resendKey !== "") {
    throw new Error("SMTP_URL and RESEND_API_KEY are both set: mail to customers goes one way — unset one");
  }
  if (smtpUrl === "" && resendKey === "") {
    if (from === "") return null;
    throw new Error("mail is PARTIALLY configured: MAIL_FROM is set without SMTP_URL (or RESEND_API_KEY) — set both or neither");
  }
  if (from === "") {
    throw new Error(`mail is PARTIALLY configured: set both of ${smtpUrl !== "" ? "SMTP_URL" : "RESEND_API_KEY"}, MAIL_FROM or neither`);
  }
  if (smtpUrl !== "") {
    let parsed: URL;
    try {
      parsed = new URL(smtpUrl);
    } catch {
      throw new Error("SMTP_URL must be a URL of the form smtp[s]://user:pass@host:port");
    }
    if (parsed.protocol !== "smtp:" && parsed.protocol !== "smtps:") {
      throw new Error("SMTP_URL must use the smtp: or smtps: scheme");
    }
  }
  const replyTo = trimmed(env, "MAIL_REPLY_TO") || null;
  return {
    transport: smtpUrl !== "" ? { kind: "smtp", url: smtpUrl } : { kind: "resend", apiKey: resendKey },
    from,
    replyTo,
    links: theOrigin !== null
      // One origin is the whole of a self-hosted server: every link names it, and it is the only
      // permitted link base.
      ? {
        appUrl: theOrigin, siteUrl: theOrigin, adminUrl: null,
        supportEmail: replyTo ?? bareAddress(from), allowedOrigins: [theOrigin],
      }
      : {
        appUrl: trimmed(env, "MAIL_APP_URL") || DEFAULT_APP_URL,
        siteUrl: trimmed(env, "MAIL_SITE_URL") || "https://ohmail.app",
        adminUrl: trimmed(env, "TF_ADMIN_URL") || "https://admin.ohmail.app",
        supportEmail: trimmed(env, "MAIL_SUPPORT_EMAIL") || "support@ohmail.app",
        allowedOrigins: null,
      },
  };
}

const atLeast24 = (env: NodeJS.ProcessEnv, key: string): string | null => {
  const raw = trimmed(env, key);
  return raw.length >= 24 ? raw : null;
};

/** Use the same credential on a serving host and on a failed configuration probe. */
export function healthDetailSecretOf(env: NodeJS.ProcessEnv): string | null {
  for (const name of ["TF_HEALTH_SECRET", "TF_ALERT_SECRET", "CRON_SECRET"]) {
    if (present(env, name)) return atLeast24(env, name);
  }
  return null;
}

/** A bearer that can stand in one header line: printable, no space, bounded. */
const HEADER_TOKEN = /^[\x21-\x7e]{1,4096}$/;

/**
 * The operator's Photon-compatible geocoder, or null. The address can stand alone when the
 * geocoder needs no bearer. The bearer requires an address. The address follows the rule of every
 * service this program calls: https, or plain http to a private service name only, since what a
 * person typed rides each request. A refusal names the variables without revealing their values.
 */
function loadPlaces(env: NodeJS.ProcessEnv): Settings["places"] {
  const raw = trimmed(env, "PLACES_SUGGEST_URL");
  const token = trimmed(env, "PLACES_SUGGEST_TOKEN");
  if (raw === "") {
    if (token === "") return null;
    throw new Error("PLACES_SUGGEST_TOKEN is set without PLACES_SUGGEST_URL — set the address, or unset the token");
  }
  if (token !== "" && !HEADER_TOKEN.test(token)) {
    throw new Error("PLACES_SUGGEST_TOKEN must be printable characters without spaces, at most 4096");
  }
  return { address: parseServiceAddress("PLACES_SUGGEST_URL", raw), token: token === "" ? null : token };
}

/** `TF_API_CLOCKS=1`, and what it needs: the routes it drives are armed, and one copy can lead. */
function loadClocks(
  env: NodeJS.ProcessEnv, door: SettingsDoorInput, alerts: Settings["alerts"], database: DatabaseSettings,
): Settings["clocks"] {
  if (trimmed(env, "TF_API_CLOCKS") !== "1") return { inProcess: false };
  if (door.door === "function") {
    throw new Error("TF_API_CLOCKS is set on a host that runs per request: it keeps no clock — unset it");
  }
  if (alerts === null) {
    throw new Error("TF_API_CLOCKS needs TF_ALERT_SECRET (24+ characters): the passes it drives are armed by it");
  }
  if (database.listenUrl === null) {
    throw new Error("TF_API_CLOCKS needs DATABASE_URL_SESSION: one copy leads the clocks, on a session it holds");
  }
  return { inProcess: true };
}

export function loadSettings(env: NodeJS.ProcessEnv, door: SettingsDoorInput, purpose: "serve" | "migrate" = "serve"): Settings {
  const managed = managedBy(env);
  const webClientIpSecret = managed ? env.TF_WEB_CLIENT_IP_SECRET?.trim() ?? null : null;
  const previousWebClientIpSecret = managed ? env.TF_WEB_CLIENT_IP_SECRET_PREVIOUS?.trim() || null : null;
  if (managed && purpose === "serve" && webClientIpSecret === null) {
    throw new Error("TF_WEB_CLIENT_IP_SECRET is required on the managed API");
  }
  const separate = [env.TF_ADMIN_SECRET, env.TF_HEALTH_SECRET, env.TF_ALERT_SECRET].map(value => value?.trim());
  for (const [name, signer] of [
    ["TF_WEB_CLIENT_IP_SECRET", webClientIpSecret],
    ["TF_WEB_CLIENT_IP_SECRET_PREVIOUS", previousWebClientIpSecret],
  ] as const) {
    if (signer === null) continue;
    if (signer.length < 32) throw new Error(`${name} must be at least 32 characters`);
    if (separate.includes(signer)) throw new Error(`${name} must be independent of admin, health and alert secrets`);
  }
  const clientIpHeader = managed ? env.TF_CLIENT_IP_HEADER : undefined;
  if (clientIpHeader !== undefined && clientIpHeader !== "x-real-ip") {
    throw new Error("TF_CLIENT_IP_HEADER must be x-real-ip");
  }
  const trustedProxies = loadTrustedProxies(env);
  const stagedIngress = managed ? ingressPolicyOf(env.TF_API_INGRESS_POLICY) : undefined;
  if (stagedIngress && (clientIpHeader !== "x-real-ip" || trustedProxies.length === 0)) {
    throw new Error("TF_API_INGRESS_POLICY requires TF_CLIENT_IP_HEADER and trusted ingress proxies");
  }
  const ingress = stagedIngress ?? (door.door === "process" ? DEFAULT_INGRESS_POLICY : undefined);
  // Everything below that differs between the two services asks a line of the list, never the lead.
  const chosen = chosenFor(managed);
  const staffed = chosen.staffDoor === "blind-role";
  const staffDb = staffed ? loadStaffDbConfig(env) : null;
  const admin = staffed ? loadAdminConfig(env) : null;
  const environment = environmentOf(env, door.environmentFallback);

  // How later accounts arrive (`signup`) is read with the listed origins: one origin has pairing
  // invites and nothing to configure.
  const origin = chosen.origin === "one-origin"
    ? oneOrigin(env)
    : listedOrigins(env, environment, chosen.ai === "metered");

  const database: DatabaseSettings = chosen.database === "owned"
    ? ownedDatabase(env)
    : { kind: "pooled", url: assertPooledUrl(requireEnv(env, MANAGED_LEAD)), listenUrl: loadSseListenUrl(env) };

  const portRaw = trimmed(env, "PORT");
  const port = portRaw === "" ? DEFAULT_PORT : Number(portRaw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT must be an integer between 1 and 65535");
  }

  const keyRing = loadKeyRing(env, chosen.keyRetirement);
  const customerMail = loadCustomerMail(env, chosen.mailLinks === "the-origin" ? origin.appOrigin : null);

  // A leftover payments variable is a refused start where no payments code may be near.
  if (chosen.paymentVariables === "refused") assertNoStaleStripeEnv(env);
  let ai: Settings["ai"];
  if (chosen.ai === "metered") {
    // The provider choice is the operator's of a self-hosted server: here it refuses.
    assertNoAiProviderChoice(env);
    const apiKey = loadAnthropicKey(env);
    ai = apiKey === null ? null : { kind: "metered-anthropic", apiKey };
  } else {
    // The worker's rule for the same variable: a non-negative integer, never echoed.
    const timeoutRaw = trimmed(env, "TF_AI_TIMEOUT_MS");
    const timeoutMs = timeoutRaw === "" ? null : Number(timeoutRaw);
    if (timeoutMs !== null && (!Number.isInteger(timeoutMs) || timeoutMs < 0)) {
      throw new Error("TF_AI_TIMEOUT_MS must be a non-negative integer of milliseconds");
    }
    const operator = aiProviderEnv(env);
    ai = operator === null ? null : { kind: "operator", env: operator, timeoutMs };
  }

  // The credential of the scheduler that pokes the passes, where one does.
  const cronSecret = chosen.sendClock === "poked" ? atLeast24(env, "CRON_SECRET") : null;
  const alertsEnv = loadAlertsEnv(env, customerMail !== null);
  const alerts = alertsEnv === null ? null : { ...alertsEnv, cronSecret };
  // On the managed service the mail about a refused mailbox sign-in is on: only its two other words, or one it does
  // not know, change that. A start date of its own is the operator's to write; `log` and `send` read the same one.
  const signInMail = trimmed(env, "TF_SIGN_IN_MAIL") || "send";
  const signInMailSince = trimmed(env, "TF_SIGN_IN_MAIL_SINCE") || SIGN_IN_MAIL_SINCE;

  const allowances = loadAllowances(env);
  const dials = chosen.privateDials === "operator-switch";
  const build = { ...loadBuild(env, door, chosen.buildIdentity, environment), release: door.release?.trim() || null };
  const rotationSecret = managed && door.door === "process" ? trimmed(env, "TF_DB_ROTATION_SECRET") : "";
  const deployment = rotationSecret.length >= 32 ? runtimeDeploymentId(env) : "";
  const rotationProof = deployment &&
    build.error === null && /^[0-9a-f]{40}$/.test(build.version) && database.listenUrl
    ? { secret: rotationSecret, revision: build.version, deployment, pooled: database.url, session: database.listenUrl }
    : undefined;

  return {
    door: door.door,
    managed,
    environment,
    origin,
    database,
    ...(rotationProof ? { rotationProof } : {}),
    keyRing,
    // A blank release is none: `/hello` must never state an empty one.
    build,
    clientReports: rolloutEnabled("TF_CLIENT_REPORTS", env.TF_CLIENT_REPORTS),
    clientReportsPhones: rolloutEnabled("TF_CLIENT_REPORTS_PHONES", env.TF_CLIENT_REPORTS_PHONES),
    newDeviceMail: rolloutEnabled("TF_NEW_DEVICE_MAIL", env.TF_NEW_DEVICE_MAIL),
    draftFiles: present(env, "OHMAIL_DRAFT_FILES") ? draftFilesTakenFor(trimmed(env, "OHMAIL_DRAFT_FILES")) : null,
    ...startSettings(env),
    ...(present(env, "TF_START_VETO")
      ? { startVeto: trimmed(env, "TF_START_VETO").split(",").map((name) => name.trim()).filter(Boolean) }
      : {}),
    sse: loadSse(env, door, chosen.events, database.listenUrl !== null),
    customerMail,
    storage: loadStorageConfig(env, origin.appOrigin ?? DEFAULT_APP_URL),
    ai,
    entitlements: loadEntitlements(env, chosen.metering),
    alerts,
    cronSecret,
    staff: staffDb && admin
      ? { admin: admin.admin, adminError: admin.unarmed, db: staffDb.staffDb, dbError: staffDb.refusal }
      : null,
    // One resolver for the worker and both services, so they cannot accept different variable
    // sets (MS_OAUTH_* canonical, MICROSOFT_* aliases).
    msOAuth: msOAuthEnv(env),
    msDevice: chosen.deviceCodeDoor ? loadMsDevice(env) : null,
    network: {
      port,
      trustedProxies,
      ...(ingress ? { ingress } : {}),
      webClientIpSecret,
      previousWebClientIpSecret,
      clientIpHeader: clientIpHeader ?? null,
      externalDoor: loadTlsTerminator(env),
      // A self-hosted server's two switches. The managed service never dials a private address,
      // whatever its environment holds: both read false there.
      probeAllowPrivate: dials && allowances.probeAllowPrivate,
      pushAllowPrivate: dials && allowances.pushAllowPrivate,
    },
    push: { vapidPublicKey: loadVapidPublicKey(env) },
    lifecycle: {
      // Customer mail ships log-only: a mistyped value logs, it never sends.
      connectReminder: chosen.funnel && trimmed(env, "TF_CONNECT_REMINDER") === "send" ? "send" : "log",
      connectReminderSince: chosen.funnel ? trimmed(env, "TF_CONNECT_REMINDER_SINCE") || null : null,
      signInMail: chosen.funnel && (signInMail === "log" || signInMail === "send") ? signInMail : "off",
      signInMailSince: chosen.funnel ? signInMailSince : null,
      // Records only on the exact word, as the reminder sends only on its own.
      connectAttempts: chosen.funnel && trimmed(env, "TF_CONNECT_ATTEMPTS") === "record" ? "record" : "off",
    },
    healthDetailSecret: healthDetailSecretOf(env),
    clocks: loadClocks(env, door, alerts, database),
    calendar: loadCalendar(env, dials),
    places: loadPlaces(env),
    googleMail: loadGoogleMail(env),
    installId: resolveCloudInstallId(env),
  };
}

/** The first refusals of a mailbox sign-in that are mailed: the day the mail came into service, older ones never. */
const SIGN_IN_MAIL_SINCE = new Date(Date.UTC(2026, 11, 27)).toISOString();

/** The Google client for mailboxes, and its switch. Both halves of the pair, or none. */
function loadGoogleMail(env: NodeJS.ProcessEnv): Settings["googleMail"] {
  const clientId = trimmed(env, "OHCAL_GOOGLE_CLIENT_ID");
  const clientSecret = trimmed(env, "OHCAL_GOOGLE_CLIENT_SECRET");
  if (!clientId || !clientSecret) return null;
  const word = env.OHMAIL_GOOGLE_MAIL ?? "";
  if (word !== "" && word !== "0" && word !== "1") throw new Error("OHMAIL_GOOGLE_MAIL must be 1 (the sign-in offered) or unset");
  return { clientId, clientSecret, onboarding: word === "1" };
}

function rolloutEnabled(name: string, word: string | undefined): boolean {
  if (!word?.trim() || word === "0") return false;
  if (word !== "1") throw new Error(`${name} must be 1, 0 or unset`);
  return true;
}

function startSettings(env: NodeJS.ProcessEnv): Pick<Settings, "bootstrap"> {
  if (!rolloutEnabled("TF_BOOTSTRAP", env.TF_BOOTSTRAP)) return {};
  const off = env.TF_BOOTSTRAP_OFF?.split(",").map(name => name.trim()).filter(Boolean) ?? [];
  const optional = new Set(["mailboxes", "screener", "consent", "calendar", "ai", "organizer", "away",
    "screening", "profiles", "timeline", "seed"]);
  if (off.some(name => !optional.has(name))) throw new Error("TF_BOOTSTRAP_OFF names an unknown section");
  return { bootstrap: { off } };
}

/**
 * THE CALENDAR'S SETTINGS. The word is read on its exact spelling, as the other switches: a mistyped
 * value keeps the calendar off. The two connect switches are stricter, because off is their safe
 * side and a typo must not look like it: unset or `0` is off, `1` is on, and anything else refuses
 * the start by the variable's name. A switch alone offers nothing: the provider's client must be
 * configured, and its sign-in built (`offeredWays` in the services' connect door).
 */
function loadCalendar(env: NodeJS.ProcessEnv, privateDials: boolean): Settings["calendar"] {
  // Apply the same provider selection as the worker before advertising any new actions.
  const fixes = parseCalendarRollout("OHCAL_PROVIDER_FIXES", env.OHCAL_PROVIDER_FIXES);
  const capabilities = parseCalendarRollout("OHCAL_CAPABILITIES", env.OHCAL_CAPABILITIES);
  requireCalendarFixes({ fixes, capabilities });
  const offered = (name: string): boolean => {
    // As it stands, unpadded, like the private switch below: a padded 1 is not the word, and is refused.
    const word = env[name] ?? "";
    if (word !== "" && word !== "0" && word !== "1") throw new Error(`${name} must be 1 (the way offered) or unset`);
    return word === "1";
  };
  const clientId = trimmed(env, "OHCAL_GOOGLE_CLIENT_ID");
  const clientSecret = trimmed(env, "OHCAL_GOOGLE_CLIENT_SECRET");
  const google = clientId && clientSecret ? { clientId, clientSecret } : null;
  return {
    ...(fixes && { fixes }),
    ...(capabilities && { capabilities }),
    enabled: trimmed(env, "OHMAIL_CALENDAR") === "1",
    google,
    // Exactly `1`, unpadded, as the worker reads the same variable: the two programs then agree, and
    // where they did not, the dial's own refusal is the one that counts.
    policy: privateDials && env.OHCAL_ALLOW_PRIVATE === "1" ? "own-network" : "cloud",
    connect: {
      google: {
        on: offered("OHCAL_CONNECT_GOOGLE"),
        configured: google !== null,
      },
      microsoft: { on: offered("OHCAL_CONNECT_MICROSOFT"), configured: trimmed(env, "OHCAL_MICROSOFT") === "1" },
    },
    notices: { microsoftValidation: trimmed(env, "OHCAL_MICROSOFT") === "1" && present(env, "OHCAL_NOTICE_ORIGIN") },
  };
}

/** Which build this is, for a door that must answer before its settings loaded. Never throws. */
export function buildVersionOf(env: NodeJS.ProcessEnv, door: SettingsDoorInput): string {
  return door.platformBuildId?.trim() || buildIdentityOf(env, door.buildVersionFile).version;
}

/* The managed blocks and the cookie rule, for the function door's own names (`apps/api-vercel`). */
export * from "./settings/managed.js";
export { allowCookieAuthFor, allowCookieAuthForRequest, assertedHosts } from "./cookie-auth.js";
export { isPrivateServiceName, parseServiceAddress, type ServiceAddress, type ServiceTransport } from "./settings/service-address.js";
