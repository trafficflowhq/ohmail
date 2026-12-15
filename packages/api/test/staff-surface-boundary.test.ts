import ts from "typescript";
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { apiRoutes } from "@trafficflow/api";
/* A private JS scanner; `packages/api/test` is not a payload root, so importing it is allowed. */
import { withoutComments } from "../../../scripts/lib/source-scan.mjs";
import { adminRoutes } from "../src/routes/admin.js";
import { adminStaffRoutes } from "../src/routes/admin-staff.js";
import { adminActionRoutes } from "../src/routes/admin-actions.js";
import { adminOAuthRoutes } from "../src/routes/admin-oauth.js";
import { billingLinkAnswer, mailboxResyncAnswer } from "../src/admin-write-wire.js";

/**
 * THE STAFF SURFACE HANDS OVER NO ACCOUNT AND NO MAIL, AS A CLOSED LIST.
 *
 * `admin-content-isolation.test.ts` proves no staff answer carries a byte of any column it was not
 * granted. This file states the other half: what a staff identity can DO. A compromised console, a
 * stolen staff session or the console's own server secret must not become a way into a person's
 * account. So:
 *
 *  1. every `/admin/*` route the table mounts has a capability from a closed vocabulary, and the
 *     writes are named one by one: a new staff route fails here until somebody writes down what it
 *     can do to an account;
 *  2. the admin secret authorises nothing outside `/admin/*`;
 *  3. the staff modules import no door into a customer's account (session or cookie minting, a
 *     mailbox connection, a credential table, a mail table), and every import they do make is listed:
 *     a new one is a line a reviewer reads beside the sentence above;
 *  4. the two support writes answer a fixed set of keys, none of them a token, link or address.
 */

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "..", "src");
const keyOf = (r: { method: string; pattern: string }): string => `${r.method} ${r.pattern}`;

/* ── 1. the capability census ────────────────────────────────────────────────────────────────── */

type Capability =
  /** Answers account metadata on the content-blind connection, or staff's own records. */
  | { kind: "read" }
  /** The staff identities themselves: sign-in, second factor, session, role grants, the signed assertion. No customer account. */
  | { kind: "staff-self" }
  /** One support act on one account, named: what it changes, and why it reveals and hands over nothing. */
  | { kind: "support-write"; effect: string }
  /** The deployment's own configuration, named the same way. */
  | { kind: "deployment"; effect: string };

const READ = { kind: "read" } as const;
const SELF = { kind: "staff-self" } as const;

const STAFF_CAPABILITIES: Readonly<Record<string, Capability>> = {
  "GET /admin/overview": READ,
  "GET /admin/accounts": READ,
  "GET /admin/accounts/:id": READ,
  "GET /admin/accounts/:id/staff-activity": READ,
  "GET /admin/search": READ,
  "GET /admin/sync-roster": READ,
  "GET /admin/funnel": READ,
  "GET /admin/worker": READ,
  "GET /admin/actions": READ,
  "GET /admin/engagement": READ,
  "GET /admin/storage": READ,
  "GET /admin/staff-activity": READ,
  "GET /admin/alerts/history": READ,
  "GET /admin/connect-attempts": READ,
  "POST /admin/staff/list": READ,
  "POST /admin/oauth/microsoft": READ,
  "POST /admin/staff/session": SELF,
  "POST /admin/staff/totp/begin": SELF,
  "POST /admin/staff/totp/confirm": SELF,
  "POST /admin/staff/step-up": SELF,
  "POST /admin/staff/totp/reset": SELF,
  "POST /admin/staff/whoami": SELF,
  "POST /admin/staff/sign-out": SELF,
  "POST /admin/staff/assertion": SELF,
  "POST /admin/staff/roles": SELF,
  "POST /admin/mailboxes/resync": {
    kind: "support-write",
    effect: "clears one mailbox's retry backoff; reads no credential and no letter",
  },
  "POST /admin/accounts/:id/billing-link": {
    kind: "support-write",
    effect: "mails the account's own login the billing page, which asks that person to sign in; no token, and staff never see the address",
  },
  "POST /admin/oauth/microsoft/save": {
    kind: "deployment",
    effect: "rotates or clears the Microsoft client secret and switches onboarding; never the client id, tenant, redirect URIs or scopes",
  },
};

const adminInTable = apiRoutes.filter((r) => r.pattern.startsWith("/admin/"));

describe("every staff route says what it can do to an account", () => {
  it("names every /admin route the table mounts, in both directions", () => {
    expect(
      adminInTable.map(keyOf).sort(),
      "a staff route this census does not name, or a name the table no longer mounts: write its capability in STAFF_CAPABILITIES",
    ).toEqual(Object.keys(STAFF_CAPABILITIES).sort());
  });

  it("every GET is a read, and the writes are exactly the three named ones", () => {
    for (const r of adminInTable.filter((x) => x.method === "GET")) {
      expect(STAFF_CAPABILITIES[keyOf(r)]?.kind, keyOf(r)).toBe("read");
    }
    const writes = Object.entries(STAFF_CAPABILITIES)
      .filter(([, c]) => c.kind === "support-write" || c.kind === "deployment").map(([k]) => k).sort();
    expect(writes).toEqual([
      "POST /admin/accounts/:id/billing-link",
      "POST /admin/mailboxes/resync",
      "POST /admin/oauth/microsoft/save",
    ]);
  });

  it("the staff route modules mount nothing outside /admin/", () => {
    const groups = [...adminRoutes, ...adminStaffRoutes, ...adminActionRoutes, ...adminOAuthRoutes];
    expect(groups.length).toBe(Object.keys(STAFF_CAPABILITIES).length);
    for (const r of groups) expect(r.pattern.startsWith("/admin/"), keyOf(r)).toBe(true);
  });

  it("no route path names a door into an account", () => {
    // A second, coarser reading of the same list: a route someone classified in a hurry still fails
    // here if its path says what it is.
    const DOOR_WORDS = /impersonat|masquerad|view-?as|login-?as|sign-?in-?as|magic|export|password|recovery|credential|refresh-?token|pair|device|messages|threads|bodies|attachments|drafts/i;
    for (const key of [...Object.keys(STAFF_CAPABILITIES), ...adminInTable.map(keyOf)]) {
      expect(DOOR_WORDS.test(key), key).toBe(false);
    }
    expect(DOOR_WORDS.test("POST /admin/accounts/:id/impersonate"), "the pattern bites").toBe(true);
  });
});

/* ── 2. the admin secret authorises /admin/* only ───────────────────────────────────────────── */

function sources(dir: string, into: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) sources(p, into);
    else if (p.endsWith(".ts")) into.push(p);
  }
  return into;
}

describe("the admin secret opens nothing but the staff surface", () => {
  it("only the staff route modules and the staff step-up read deps.admin", () => {
    // `deps.adminDb` is the content-blind connection, which the alert passes also use; the SECRET
    // lives on `deps.admin`, and only these files may read it.
    const readers = sources(SRC)
      .filter((p) => /\bdeps\.admin\b(?!Db)/.test(withoutComments(readFileSync(p, "utf8")) as string))
      .map((p) => relative(SRC, p)).sort();
    expect(readers).toEqual([
      "routes/admin-actions.ts",
      "routes/admin-oauth.ts",
      "routes/admin-staff.ts",
      "routes/admin.ts",
      "staff-step-up.ts",
    ]);
  });
});

/* ── 3. the staff modules' imports ──────────────────────────────────────────────────────────── */

/** Every runtime import binding of one source, as `specifier#name`; `import type` is erased and skipped. */
function importsOf(src: string): string[] {
  const text = withoutComments(src) as string;
  const out: string[] = [];
  for (const m of text.matchAll(/(^|[\s;}])import\s+([\s\S]*?)from\s*["']([^"']+)["']/g)) {
    const clause = (m[2] ?? "").trim();
    if (/^type[\s{]/.test(clause)) continue;
    const inner = /\{([\s\S]*)\}/.exec(clause);
    const names = inner
      ? inner[1]!.split(",").map((s) => s.trim()).filter((s) => s && !s.startsWith("type ")).map((s) => s.split(/\s+as\s+/)[0]!.trim())
      : [];
    const bare = clause.replace(/\{[\s\S]*\}/, "").replace(/,/g, " ").trim();
    if (bare) names.push(bare);
    for (const n of names) out.push(`${m[3]}#${n}`);
  }
  return out.sort();
}

/**
 * Names that open a customer's account or its mail. None may be imported by a staff module, under
 * any specifier: session and cookie minting, the mailbox connections, the credential and token
 * tables, the mail tables, and the customer route groups that do these things.
 */
const DOORS: ReadonlySet<string> = new Set([
  "AuthService", "makeAuthService", "makeSessionLifecycle", "SessionLifecycle", "resolveSession", "holdLiveSession",
  "sessionCookies", "enrollmentCookies", "clearSessionCookies", "ownerCookieValue", "OWNER_COOKIE",
  "makeOpenAdapter", "makeSendAdapter", "sendConnections", "closeKeptImap",
  "mailboxCredentials", "calCredentials", "credentials", "refreshTokens", "loginTokens", "pairingTokens",
  "recoveryCodes", "totpSecrets", "sessions", "devices", "users",
  "messages", "messageBodies", "messageInstances", "drafts", "attachments", "threads",
  "exportRoutes", "passwordRoutes", "pairRoutes", "pairRedeemRoutes", "pairHandoffRoutes", "recoveryRoutes",
  "deviceRoutes", "accountRoutes", "authRoutes", "sessionLifecycleRoutes", "totpRoutes", "webauthnRoutes",
  "messageRoutes", "threadRoutes", "searchRoutes", "draftsRoutes", "attachmentRoutes", "mailboxOAuthRoutes",
]);

/** What each staff module imports today. A new binding fails until it is written here. */
const STAFF_IMPORTS: Readonly<Record<string, readonly string[]>> = {
  "routes/admin.ts": [
    "../query-bounds.js#pagingNumber", "../secret-auth.js#presentsSecret", "../secret-auth.js#secretRouteJson",
    "../staff-audit.js#adoptRequestId", "../staff-audit.js#queryHmacOf", "../staff-audit.js#recordStaffEvents",
    "../staff-audit.js#rolesAdmit", "../staff-audit.js#staffDb", "../version.js#API_VERSION",
    "./admin-staff.js#actorOf", "./admin-staff.js#listStaffMembers", "./admin-staff.js#resolveStaffSession",
    "./health-cloud.js#CHECK_DEFINITION_MARKERS", "./health-cloud.js#CLOUD_FK_MARKERS", "./health-cloud.js#CLOUD_INDEX_MARKERS",
    "./health-cloud.js#CLOUD_TIER_MARKERS", "./health-cloud.js#EXPECTED_MARKERS", "./health-cloud.js#FUNCTION_DEFINITION_MARKERS",
    "./health-cloud.js#SCHEMA_MARKER_JOURNAL_TAG", "./health.js#healthFault", "./health.js#probeDatabase",
    "@trafficflow/core#silentLogger",
    "@trafficflow/db/cloud#DEFAULT_ALERT_THRESHOLDS", "@trafficflow/db/cloud#GOOGLE_MAIL_SIGN_IN_WARN_AT",
    "@trafficflow/db/cloud#alertSchemaReadable", "@trafficflow/db/cloud#googleMailSignInsUsed",
    "@trafficflow/services#ADMIN_BATCH_MAX", "@trafficflow/services#ADMIN_CONNECT_ATTEMPTS_DEFAULT_DAYS",
    "@trafficflow/services#ADMIN_CONNECT_ATTEMPTS_MAX", "@trafficflow/services#ADMIN_CONNECT_ATTEMPTS_MAX_DAYS",
    "@trafficflow/services#ADMIN_FUNNEL_WINDOW_MAX_DAYS", "@trafficflow/services#ADMIN_RESOLVED_ALERTS_DEFAULT_DAYS",
    "@trafficflow/services#ADMIN_RESOLVED_ALERTS_MAX_DAYS", "@trafficflow/services#ADMIN_STORAGE_MAX",
    "@trafficflow/services#ADMIN_SYNC_ROSTER_MAX", "@trafficflow/services#STAFF_AUDIT_ACTIONS",
    "@trafficflow/services#adminAccountDetail", "@trafficflow/services#adminAccounts", "@trafficflow/services#adminAccountsByIds",
    "@trafficflow/services#adminActions", "@trafficflow/services#adminAlertDrivers", "@trafficflow/services#adminAlertReading",
    "@trafficflow/services#adminConnectAttempts", "@trafficflow/services#adminEngagement", "@trafficflow/services#adminFunnel",
    "@trafficflow/services#adminLatestResolvedAlerts", "@trafficflow/services#adminPlatformSignals", "@trafficflow/services#adminSearch",
    "@trafficflow/services#adminStaffActivity", "@trafficflow/services#adminStaffFeed", "@trafficflow/services#adminStorage",
    "@trafficflow/services#adminSyncRoster", "@trafficflow/services#adminWorker", "@trafficflow/services#adminWorkerInstances",
    "@trafficflow/services#isUuid",
  ],
  "routes/admin-staff.ts": [
    "../context.js#clientIp", "../secret-auth.js#presentsSecret", "../secret-auth.js#secretRouteJson",
    "../staff-assertion.js#STAFF_ASSERTION_ISSUER", "../staff-assertion.js#STAFF_ASSERTION_MAX_REQUESTS",
    "../staff-assertion.js#STAFF_ASSERTION_READ_TTL_SECONDS", "../staff-assertion.js#STAFF_ASSERTION_WRITE_TTL_SECONDS",
    "../staff-assertion.js#mintStaffAssertion", "../staff-assertion.js#newJti", "../staff-assertion.js#requestDigest",
    "../staff-audit.js#StaffAuditWriteError", "../staff-audit.js#adoptRequestId", "../staff-audit.js#queryHmacOf",
    "../staff-audit.js#recordStaffEvents", "../staff-audit.js#rolesAdmit", "../staff-audit.js#staffDb",
    "@trafficflow/db#carryBinding",
    "@trafficflow/db/cloud#STAFF_ROLES", "@trafficflow/db/cloud#authThrottle", "@trafficflow/db/cloud#staffAuditLog",
    "@trafficflow/db/cloud#staffRoleGrants", "@trafficflow/db/cloud#staffSessions", "@trafficflow/db/cloud#staffUsers",
    "@trafficflow/services#AUDIT_PATH_RE", "@trafficflow/services#STAFF_STEP_UP_WINDOW_SECONDS",
    "@trafficflow/services#generateToken", "@trafficflow/services#hashToken", "@trafficflow/services#isUuid",
    "@trafficflow/services#newTotpSecret", "@trafficflow/services#scryptHasher", "@trafficflow/services#throttleKeysFor",
    "@trafficflow/services#totpUri", "@trafficflow/services#verifyTotp",
    "drizzle-orm#and", "drizzle-orm#eq", "drizzle-orm#isNull", "drizzle-orm#sql", "node:crypto#randomUUID",
  ],
  "routes/admin-actions.ts": [
    "../admin-write-wire.js#billingLinkAnswer", "../admin-write-wire.js#mailboxResyncAnswer",
    "../secret-auth.js#presentsSecret", "../secret-auth.js#secretRouteJson",
    "../staff-audit.js#StaffAuditWriteError", "../staff-audit.js#adoptRequestId", "../staff-audit.js#recordStaffEvents",
    "../staff-audit.js#rolesAdmit", "../staff-audit.js#staffActOn", "../staff-audit.js#staffDb", "../staff-audit.js#staffEventRow",
    "../staff-step-up.js#withStaffStepUp",
    "./admin-staff.js#actorOf", "./admin-staff.js#resolveStaffSession", "./admin-staff.js#staffTokenOf",
    "./shared.js#entitlementsPort", "@trafficflow/core#silentLogger",
    "@trafficflow/db/cloud#BILLING_LINK_CAP", "@trafficflow/db/cloud#BillingLinkAuditError", "@trafficflow/db/cloud#claimBillingLink",
    "@trafficflow/db/cloud#handBackBillingLink", "@trafficflow/db/cloud#resyncMailbox",
    "@trafficflow/services#STAFF_REASON_CODES", "@trafficflow/services#isUuid",
  ],
  "routes/admin-oauth.ts": [
    "../secret-auth.js#presentsSecret", "../secret-auth.js#secretRouteJson",
    "../staff-audit.js#adoptRequestId", "../staff-audit.js#recordStaffEvents", "../staff-audit.js#rolesAdmit", "../staff-audit.js#staffDb",
    "../staff-step-up.js#withStaffStepUp",
    "./admin-staff.js#actorOf", "./admin-staff.js#resolveStaffSession", "./admin-staff.js#staffTokenOf",
    "@trafficflow/core#MS_TENANT_RE", "@trafficflow/core#silentLogger",
    "@trafficflow/db/cloud#MICROSOFT_PROVIDER", "@trafficflow/db/cloud#MS_DEFAULT_SCOPES",
    "@trafficflow/db/cloud#readOAuthProviderConfig", "@trafficflow/db/cloud#resolveOAuthProviderConfig",
    "@trafficflow/db/cloud#webRedirectUri", "@trafficflow/db/cloud#writeOAuthProviderConfig",
  ],
  "staff-audit.ts": [
    "./context.js#doorDb",
    "@trafficflow/db#BindingRefusedError", "@trafficflow/db#accounts", "@trafficflow/db#bindingOf", "@trafficflow/db#doorKeyDb",
    "@trafficflow/db#mailboxes", "@trafficflow/db/cloud#staffAuditEvents",
    "@trafficflow/services#StaffAuditDetailError", "@trafficflow/services#checkedDetail", "@trafficflow/services#isUuid",
    "@trafficflow/services#passContext",
    "drizzle-orm#eq", "node:crypto#createHmac", "node:crypto#randomUUID",
  ],
  "staff-step-up.ts": [
    "./routes/admin-staff.js#resolveStaffSession", "./routes/admin-staff.js#staffTokenOf",
    "./secret-auth.js#presentsSecret", "./secret-auth.js#secretRouteJson", "./staff-audit.js#staffDb",
    "@trafficflow/services#STAFF_STEP_UP_WINDOW_SECONDS",
  ],
  "staff-assertion.ts": [
    "node:crypto#createHash", "node:crypto#createPrivateKey", "node:crypto#createPublicKey",
    "node:crypto#randomUUID", "node:crypto#sign", "node:crypto#verify",
  ],
  "admin-write-wire.ts": [],
};

describe("the staff modules import no door into an account", () => {
  it("each staff module's imports are the listed ones, and none is a door", () => {
    for (const [file, pinned] of Object.entries(STAFF_IMPORTS)) {
      const got = importsOf(readFileSync(join(SRC, file), "utf8"));
      expect(got.filter((b) => DOORS.has(b.slice(b.indexOf("#") + 1))), `${file}: a door into an account`).toEqual([]);
      expect(got, `${file}: an import this census does not list; say here what it lets staff do`).toEqual([...pinned].sort());
    }
  });

  it("CONTROL: the reader sees a door, an alias and a default import, and skips a type import", () => {
    const got = importsOf([
      'import { sessionCookies as mint, eq } from "../cookies.js";',
      'import type { Tx } from "@trafficflow/db";',
      "// import { makeOpenAdapter } from \"../attachments-adapter.js\";",
      'import Adapter from "../attachments-adapter.js";',
    ].join("\n"));
    expect(got).toEqual(["../attachments-adapter.js#Adapter", "../cookies.js#eq", "../cookies.js#sessionCookies"]);
    expect(got.some((b) => DOORS.has(b.slice(b.indexOf("#") + 1)))).toBe(true);
  });
});

/* ── 4. what a support write answers ────────────────────────────────────────────────────────── */

describe("a support write answers no token, link or address", () => {
  const at = new Date(0);
  const LEAKY = /token|secret|password|url|link|href|address|email|subject|snippet|body|credential/i;

  it("the billing link answers counts, ids and the acting staff member", () => {
    const a = billingLinkAnswer({ accountId: "a", sendsToday: 1, limit: 3, auditId: "x", auditAt: at, actor: "staff", at });
    expect(Object.keys(a).sort()).toEqual(["accountId", "action", "actor", "at", "audit", "limit", "ok", "sendsToday", "sent"]);
    for (const k of Object.keys(a)) expect(LEAKY.test(k), k).toBe(false);
  });

  it("the mailbox release answers ids, a flag and a time", () => {
    const a = mailboxResyncAnswer({
      mailboxId: "m", accountId: "a", changed: true, clearedRetryAfter: at, auditId: "x", auditAt: at, actor: "staff", at,
    });
    expect(Object.keys(a).sort()).toEqual(["accountId", "action", "actor", "at", "audit", "changed", "clearedRetryAfter", "mailboxId", "ok"]);
    for (const k of Object.keys(a)) expect(LEAKY.test(k), k).toBe(false);
  });
});

/** A route can take staff authority without having an admin path or spelling deps.admin. */
const staffBindings = new Set(["admin", "resolveStaffSession", "staffActOn", "staffDb", "withStaffStepUp", "presentsSecret"]);

function inspect(file: string, visit: (node: ts.Node) => void): void {
  const source = ts.createSourceFile(file, readFileSync(join(SRC, file), "utf8"), ts.ScriptTarget.Latest, true);
  function walk(node: ts.Node): void {
    visit(node);
    ts.forEachChild(node, walk);
  }
  walk(source);
}

function member(node: ts.Node): string | undefined {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node)) {
    return ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text : "*";
  }
  if (ts.isBindingElement(node) || ts.isImportSpecifier(node)) {
    const name = node.propertyName ?? node.name;
    return ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : undefined;
  }
  return undefined;
}

it("limits staff authority across all paths, including aliases and destructuring", () => {
  const unexpected = new Set<string>();
  for (const path of sources(SRC)) {
    const file = relative(SRC, path);
    if (Object.hasOwn(STAFF_IMPORTS, file)) continue;
    inspect(file, (node) => {
      const name = member(node);
      if (!name || !staffBindings.has(name)) return;
      // These two use the same constant-time comparison for alerts and scheduled work.
      if (name === "presentsSecret" && ["routes/internal.ts", "routes/alert-drill.ts"].includes(file)) return;
      unexpected.add(`${file}: ${name}`);
    });
  }
  expect([...unexpected]).toEqual([]);
});

const staffDependencies: Record<string, string[]> = {
  "routes/admin.ts": ["admin", "adminDb", "allowCookieAuth", "db", "googleMail", "health", "keyProvider", "logger", "now"],
  "routes/admin-actions.ts": ["admin", "logger", "now", "services.customerMail"],
  "routes/admin-oauth.ts": ["admin", "db", "keyProvider", "logger", "msOAuth", "now"],
  "routes/admin-staff.ts": ["admin", "keyProvider", "logger", "now", "requestId"],
  "staff-audit.ts": ["now", "requestId"],
  "staff-step-up.ts": ["admin", "logger", "now"],
};

// Keep the dependency object visible to the member checks, including when passed to a helper.
const dependencyConsumers = new Set([
  "adminRoute", "adoptRequestId", "apiHealthFor", "authorizeEnrollment", "check", "doorDb",
  "emailKey", "entitlementsPort", "identityLocked", "ipKey", "next", "readConfig", "readStaffTotp",
  "recordSignOut", "reserveStaffPassword", "run", "staffActOn", "staffDb", "verifyStaffTotp",
]);

function directDependencyUse(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (ts.isParameter(parent)) return parent.name === node;
  if (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) return parent.expression === node;
  if (ts.isVariableDeclaration(parent)) return parent.initializer === node && ts.isObjectBindingPattern(parent.name);
  if (!ts.isCallExpression(parent)) return false;
  const target = parent.expression;
  return dependencyConsumers.has(ts.isCallExpression(target) ? target.expression.getText() : target.getText());
}

// Include the account-bound writes behind the handlers. No staff module gets raw SQL execution.
const staffTables: Record<string, string[]> = {
  "routes/admin-staff.ts": ["authThrottle", "staffAuditLog", "staffRoleGrants", "staffSessions", "staffUsers"],
  "staff-audit.ts": ["accounts", "mailboxes", "staffAuditEvents"],
  "../../db/src/mailbox-resync.ts": ["auditLog", "mailboxes", "staffAuditEvents"],
  "../../db/src/billing-link.ts": ["accountLifecycleNotices", "accountSettings", "accounts", "staffAuditEvents", "users"],
};

it("pins dependency reads and database targets of staff handlers and support writes", () => {
  for (const file of new Set([...Object.keys(STAFF_IMPORTS), ...Object.keys(staffTables)])) {
    const deps = new Set<string>();
    const tables = new Set<string>();
    inspect(file, (node) => {
      if (node.kind === ts.SyntaxKind.ImportKeyword && ts.isCallExpression(node.parent)) deps.add("dynamic import");
      if (ts.isIdentifier(node) && node.text === "deps" && !directDependencyUse(node)) deps.add("indirect dependency");
      if (ts.isTaggedTemplateExpression(node) && node.tag.getText().startsWith("sql")) {
        // Existing subqueries interpolate schema bindings. A literal table bypasses the import census.
        if (/\b(?:from|join|update|into)\s+["a-z_]/i.test(node.template.getText())) tables.add("literal SQL table");
      }
      const name = member(node);
      if (!name) return;
      if (["execute", "raw", "$client"].includes(name) || (name === "query" && node.getText() !== "r.query")) tables.add(name);
      if (ts.isBindingElement(node) && ts.isVariableDeclaration(node.parent.parent)
        && node.parent.parent.initializer?.getText() === "deps") deps.add(name);
      if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return;
      const receiver = node.expression.getText();
      if (receiver === "deps") deps.add(name === "services" ? `services.${member(node.parent) ?? "*"}` : name);
      if (!ts.isCallExpression(node.parent) || node.parent.expression !== node) return;
      if (!/^(from|insert|update|delete|innerJoin|leftJoin|rightJoin|fullJoin|crossJoin)$/.test(name)) return;
      if (name === "from" && ["Buffer", "Array"].includes(receiver)) return;
      if (name === "update" && /^createH(?:mac|ash)\(/.test(receiver)) return;
      tables.add(node.parent.arguments[0]?.getText() ?? "*");
    });
    expect([...deps].sort(), file).toEqual(staffDependencies[file] ?? []);
    expect([...tables].sort(), file).toEqual(staffTables[file] ?? []);
  }
});
