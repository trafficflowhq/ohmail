import { calendarSwitchHealth } from "@trafficflow/services/calendar";
import { draftCounters } from "../draft-counters.js";
import { mayReadHealthDetails } from "../secret-auth.js";
import { sql } from "drizzle-orm";
/* THE SEAM THAT DECIDES WHETHER THE SCHEMA CENSUS BELOW CAN BE ASKED AT ALL. Branched on the
   handle's own brand rather than on a `typeof` probe or an environment variable — the same rule
   every other reader of the two stores follows, and the only one a caller cannot get wrong by
   forgetting to set something. */
import { dialect, dialectOf } from "@trafficflow/db/dialect";
import { staffChannelWord } from "@trafficflow/db";
import { kekEnvIdentity } from "@trafficflow/core/mail";
import { fullSchemaCensus, type SchemaCensus } from "./health-census.js";
import { hostHealthDetails, mailTierMarkers, probePostgres, postgresHealthResponse } from "./health-markers.js";
import { API_VERSION } from "../version.js";
import type { ApiDeps } from "../deps.js";
import type { Route } from "../router.js";

/**
 * `GET /health` — liveness + identity. `public` (a probe has no credential), `anonymous` (an
 * ambient cookie once cost a query outside this try/catch, turning a database outage into a
 * generic 500), `raw` (no envelope above — this handler never throws). It must not lie in either
 * direction: database unreachable ⇒ 503 `database_unreachable`; schema incomplete ⇒ 503
 * `schema_incomplete`; missing `pg_trgm` ⇒ 200 with `pgTrgm: false`; a KEK fault or no build
 * identity in production ⇒ 503 with the reason. One round trip: the probes are one statement.
 * `cookieAuth` reports this request's cookie/bearer split; `alertSinks`/`pager` mirror the
 * worker's keys and `alertPasses` says how warm they are. A database error forwards the code,
 * never the driver's message.
 */


/**
 * One round trip, run once and read twice. `GET /admin/overview` has to publish the same
 * `ApiHealth` a probe would see — the console's claim is that it renders what `/health` says, not
 * a second opinion — and the only way for two endpoints to agree is to execute the same statement
 * and the same verdict; a copy of this SQL in `admin-service.ts` would drift on the first schema
 * marker added, invisibly, both endpoints still 200. It returns the raw probe rather than a
 * rendered body because the two callers need different shapes: `/health` has a published body
 * this may not alter by a single key, and the console needs `ApiHealth` — the rendering stays
 * with each caller.
 */
export type HealthProbe =
  | { kind: "unreachable"; dbLatencyMs: number; errorCode: string | null }
  | { kind: "empty"; dbLatencyMs: number }
  /**
   * Reachable, and the schema census does not apply to this store. The census reads four Postgres
   * catalogs; a device store has none of them — its catalog is `sqlite_master`, a different
   * question, and its schema is guaranteed by a different journal run by a different migrator.
   * This arm exists because the store read as unreachable, measured on a working phone: `/health`
   * answered 503 `database_unreachable` while the same composition served mail — the census
   * statement throws on the device store, and "the query did not run" was indistinguishable from
   * "the database is gone". Liveness is asked first, in a way both stores answer; the census runs
   * only where its catalogs exist. `ok` on this arm means the store answered.
   */
  | { kind: "live"; dbLatencyMs: number }
  | { kind: "probed"; dbLatencyMs: number; pgTrgm: boolean; schemaOk: boolean; markersFound: number };

/**
 * WHAT A FAILED PROBE MAY SAY IT WAS. The staff console prints this string under the red banner
 * on `/reliability`, and until now it was `err.code` verbatim — the driver's word, or, one hop
 * further out, the host's. `api_health.error_code` is the closed set of driver codes this
 * codebase already names for these failures plus our own acquire timeout; anything else reads
 * `other`, which is what "the database threw something we cannot name" honestly looks like.
 *
 * The one runtime-composed member of the staff-channel registry, which is why it is in it.
 */
function probeErrorCode(err: unknown): string | null {
  return staffChannelWord("api_health.error_code", (err as { code?: unknown } | null)?.code);
}

export async function probeDatabase(
  db: ApiDeps["db"],
  /**
   * What a Postgres host is probed against. Absent ⇒ the mail tier, which is a local engine's whole
   * schema. A hosted caller passes its census: `markers`, `checkDefinitions` and
   * `functionDefinitions` REPLACE the mail tier's lists (so they carry both tiers), while
   * `indexMarkers` and `foreignKeys` EXTEND the shared mail lists.
   */
  census?: Pick<SchemaCensus,
    "markers" | "checkDefinitions" | "indexMarkers" | "functionDefinitions" | "foreignKeys">,
): Promise<HealthProbe> {
  const started = Date.now();
  /**
   * The device store's arm, deliberately before everything else. The Postgres path below stays
   * byte-for-byte as it was, including its single statement and what `dbLatencyMs` measures: the
   * hosted `/health` body is published and its test must stay identical, so the safest shape is
   * one that executes no new code on a Postgres host — this branch returns before any of it.
   * `select 1` and nothing else, through the dialect seam so it renders on either store: "does
   * the store answer" is the only question a health endpoint can ask a store whose schema it
   * cannot census.
   */
  /**
   * The test is "is it the device store", not "is it not Postgres", and the control said so:
   * written first as `dialectOf(db) !== "pg"`, which fails on an unbranded handle — `dialectOf`
   * refuses one by design — and the hosted `/health` suite hands this function hand-built fakes
   * carrying no brand; six of its cases went red, which is what that suite is for. So the
   * Postgres path is the default, and only a handle that positively identifies itself as the
   * device store takes the branch. Fail-open is right here: the decision is whether to ask five
   * Postgres catalogs a question, and an unbranded handle reaching a store at all is a violation
   * the seam refuses in its own right.
   */
  let deviceStore = false;
  try {
    deviceStore = dialectOf(db) === "sqlite";
  } catch {
    /* Unbranded: not this branch's business to diagnose. The seam refuses it at the first
       statement it composes, with a message naming the factory that owes the brand. */
    deviceStore = false;
  }
  if (deviceStore) {
    try {
      const alive = await dialect(db).exec(db, sql`select 1 as one`);
      const dbLatencyMs = Date.now() - started;
      /**
       * READ POSITIONALLY, because that is what the seam guarantees on this store.
       *
       * The device arm of `exec` answers an array of ARRAYS — the column names are gone by the time
       * a caller sees them, which is the same positional contract the device store's whole binding
       * rests on. Written first as `row.one`, it read `undefined`, `Number(undefined)` is `NaN`,
       * and a live store reported `database_probe_empty`: a false state, arrived at by asking a
       * named question of an unnamed answer. The object arm is kept as the fallback so this stays
       * correct if it is ever reached with a handle whose `exec` answers rows by name.
       */
      const first = alive[0];
      const one = Array.isArray(first) ? first[0] : (first as { one?: unknown } | undefined)?.one;
      if (Number(one) !== 1) return { kind: "empty", dbLatencyMs };
      return { kind: "live", dbLatencyMs };
    } catch (err) {
      return {
        kind: "unreachable",
        dbLatencyMs: Date.now() - started,
        errorCode: probeErrorCode(err),
      };
    }
  }
  return probePostgres(db, census, started);
}

/**
 * The fault a probed database has, ordered by severity — or null when the host is healthy.
 *
 * Ordered by blast radius: a wrong/unmigrated database first (nothing works at all), then the
 * KEK (credentials undecryptable), then build identity (unidentifiable deploy).
 */
export function healthFault(input: {
  schemaOk: boolean;
  markersFound: number;
  kekError: string | null;
  /** What `HealthConfig.kekRetirement` answered: a retired key version still named, or unreadable. */
  kekRetiredFault?: { error: string; detail: string } | null;
  buildError: string | null;
  /** What this host expects. Absent ⇒ the mail tier's count (`mailTierMarkers().expected`). */
  expected?: number;
  /** Which journal entries that count was reconciled to. Absent ⇒ the mail journal alone. */
  through?: string;
}): { error: string; detail: string } | null {
  if (!input.schemaOk) {
    return {
      error: "schema_incomplete",
      detail:
        `expected ${input.expected ?? mailTierMarkers().expected} schema markers ` +
        `(through ${input.through ?? mailTierMarkers().through}), found ${input.markersFound} — run ` +
        `'pnpm db:setup:prod' against this database`,
    };
  }
  if (input.kekError !== null) return { error: "kek_env_invalid", detail: input.kekError };
  if (input.kekRetiredFault) return { error: input.kekRetiredFault.error, detail: input.kekRetiredFault.detail };
  if (input.buildError !== null) return { error: "build_identity_unknown", detail: input.buildError };
  return null;
}

export const healthRoutes: Route[] = [
  {
    method: "GET",
    pattern: "/health",
    relay: true,
    cost: "unauthenticated",
    options: { public: true, raw: true, anonymous: true },
    handler: async (req, deps) => {
      const injected = deps.health;
      const detailed = mayReadHealthDetails(req, injected);
      const healthResponse = (status: number, body: Record<string, unknown>) =>
        renderHealth(status, detailed ? {
          ...body, counters: draftCounters(),
          dav: calendarSwitchHealth({
            fixes: deps.services?.calendarProviderFixes,
            capabilities: deps.services?.calendarCapabilities,
          }),
          feed: { capabilities: deps.services?.calendar?.capabilityProviders ?? [] },
        } : { ok: status === 200 });
      const version = injected?.version ?? API_VERSION;
      // An injected `health` is AUTHORITATIVE: the host already parsed its own environment
      // (and may have captured a KEK failure there). Without one — the test harness, and
      // any host that forgets to inject — read the environment here so the endpoint still
      // reports truthfully rather than silently claiming "no KEK".
      let kek: ReturnType<typeof kekEnvIdentity> | null = injected?.kek ?? null;
      let kekError: string | null = injected?.kekError ?? null;
      if (!injected) {
        try {
          kek = kekEnvIdentity() ?? null;
        } catch (err) {
          // Captured: the fault is published beside the verdict as `kekError`.
          kekError = err instanceof Error ? err.message : "invalid KEK environment";
        }
      }
      // A production deployment with no commit sha and no `TF_BUILD_VERSION` is a deployment
      // nobody can identify: the moment two of them behave differently, "which build is
      // this?" has no answer, and the KEK/schema comparisons lose their anchor. The host
      // still serves — this is a reporting fault, not a fatal one — but it is NOT healthy.
      const buildError = injected?.buildError ?? null;
      // Where `version` came from — see {@link BuildIdentitySource}. Published beside
      // `version`/`buildError` on every branch, like `dbProvider`, so a consumer never has to
      // infer provenance from the presence or absence of a fault.
      const buildSource = injected?.buildSource ?? null;
      // The artifact's own commit, where the host was handed one — the desktop shell's, baked at
      // build time and passed at spawn. Published only when it is there: a hosted deployment is
      // identified by `version`, and a null key would read as "this host reports a build commit
      // and has none". `unknown` IS published, because a build that cannot name itself is a
      // different state from one nobody asked.
      const buildCommit = injected?.buildCommit?.trim() || null;
      const artifact = buildCommit ? { buildCommit } : {};
      // Not a fault, and never 503: it is the tripwire for the NEXT provider migration.
      // `unrecognized` here means the connection guards have gone silent again. Emitted beside
      // `kek` on every branch, including the unhealthy ones, because a host that cannot reach its
      // database is exactly when knowing which family it dialled is worth most.
      const dbProvider = injected?.dbProvider ?? null;
      const { entitlements, aiPricing, pager, staffFaults } = await hostHealthDetails(injected);

      // WHICH SCHEMA THIS HOST IS SUPPOSED TO HAVE. A desktop install ran the mail journal alone
      // and has no billing ledger to find; probed against both, it would answer
      // `schema_incomplete` on every request for ever — which reads as "somebody forgot to
      // migrate" about a database that is complete.
      const mailOnly = injected?.schemaTier === "mail";
      // THE FULL-TIER CENSUS IS THE HOST'S TO SUPPLY, because its entries are Cloud table and
      // column names and this module ships in the desktop engine (`health-cloud.ts`). A host that
      // claims the full tier and hands over no census is a CONFIGURATION FAULT, not a host that
      // silently probes the mail half: answering "healthy" off a narrower probe is exactly the
      // "somebody forgot to migrate, and nothing said so" failure this route exists to catch.
      const fullCensus = mailOnly ? null : fullSchemaCensus();
      // A mail-tier host passes no census: the probe reads the mail tier itself, on its Postgres
      // arm only, so a device store never reaches the lists.
      const probe = await probeDatabase(deps.db, fullCensus ?? undefined);
      // BOTH TRANSPORT HOPS (`HealthConfig.dbTls`), read after the probe so its handshake is counted.
      // Contracted not to throw; a reading that faults is published as no reading, never a 503.
      let transport: Record<string, unknown> = {};
      if (injected?.dbTls) {
        try {
          transport = { ...(await injected.dbTls(probe.kind !== "unreachable")) };
        } catch {
          // A reading that faults is published as no reading: `/health` must never darken on it.
          transport = {};
        }
      }
      const identity = { version, buildSource, ...artifact, dbLatencyMs: probe.dbLatencyMs };
      const database = { kek, dbProvider, ...transport };
      const host = { entitlements, aiPricing, ...pager, ...staffFaults };
      if (probe.kind === "unreachable") {
        return healthResponse(503, {
          ok: false,
          ...identity,
          error: "database_unreachable",
          errorCode: probe.errorCode,
          ...database,
          ...host,
        });
      }
      if (probe.kind === "empty") {
        return healthResponse(503, {
          ok: false,
          ...identity,
          error: "database_probe_empty",
          ...database,
          ...host,
        });
      }

      const cookieAuth = deps.allowCookieAuth !== false;
      // The device store reports liveness and key faults. Its schema has no Postgres markers.
      if (probe.kind === "live") {
        const fault = healthFault({
          schemaOk: true, markersFound: 0, kekError, buildError, expected: 0,
        });
        return healthResponse(fault ? 503 : 200, {
          ok: fault === null,
          ...identity,
          cookieAuth,
          ...database,
          ...pager,
          ...staffFaults,
          ...(fault ?? {}),
        });
      }

      const report = await postgresHealthResponse({
        probe, fullCensus, injected, healthFault, identity, database, host, cookieAuth, kekError, buildError,
      });
      return healthResponse(report.status, report.body);
    },
  },
];

/** Always `no-store`: a cached health response is a lie about the present. */
function renderHealth(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}
