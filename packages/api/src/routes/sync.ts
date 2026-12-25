import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import { devices, sessions } from "@trafficflow/db";
import { BODY_PRELOAD_IDS_MAX, BODY_PRELOAD_LIMIT_HEADER } from "@trafficflow/core/drain-policy";
import { namedCalendarSpan, type EntityType } from "@trafficflow/services/mail";
import type { Assert, Complete, RecordKind } from "@ohmail/wire";
import { serviceContext } from "../context.js";
import { answer } from "../responses.js";
import type { Route } from "../router.js";
import type { ApiDeps } from "../deps.js";
import { mailbox, sync } from "./shared.js";
import { pagingNumber } from "../query-bounds.js";

/**
 * The EntityType values a `?types=` CSV may name; unknown tokens are dropped. `"tag"` has to be
 * here, and its absence was invisible in exactly the way this filter makes things invisible: an
 * unknown token is dropped rather than refused, so a caller asking for `types=message,tag` was
 * silently answered with messages alone — every browser tab was fine (no filter without
 * `?types=`), and the one caller that names its types (the desktop's Cloud mirror) drained a feed
 * with no vocabulary for a tag and rendered an empty rail over an account that had several. A
 * literal set rather than derived from `EntityType`: a union is erased at runtime, and the point
 * is to reject a token the reader has no materializer for. Exported for the tests that walk every type.
 */
export const VALID_TYPE_LIST = ([
  "message", "thread", "routing_decision", "approval",
  "draft", "rule", "message_state", "folder", "tag",
  // The account's settings row — the consent doorbell (`change-log.ts`). `?types=` is a REQUEST
  // as well as a description, and this filter drops unknown tokens SILENTLY — so a member
  // missing here starves every mirror that asks for it while the rest of its list keeps
  // arriving, which is exactly how the desktop's tag drought happened (`cloud-mirror.ts` tells
  // that story). The settings entity is where this list was found lagging the union.
  "settings",
  /**
   * A mailbox the account erased — the receipt the desktop's Cloud mirror names in its own
   * `?types=` list (`cloud-mirror.ts#CLOUD_SYNC_TYPES`). Missing here it would be dropped by the
   * filter above and the mirror would ask for a receipt it never receives: the mail of an erased
   * mailbox stays in the mirror and on the screen, the tag drought's shape exactly.
   */
  "mailbox",
  // A bought Screener suggestion — the narrow verdict entity (`change-log.ts`). The desktop's
  // Cloud mirror and the phone both name their types, so a member missing here would starve
  // exactly the two surfaces the entity exists to reach.
  "screener_suggestion",
  // The organizer's arrangement of a mailbox this install only reads (`change-log.ts`). The
  // phone names its types, so a member missing here would leave its reader Screener unsplit.
  "mailbox_profile",
  // The calendar's four kinds (`@ohmail/wire`, `calendar.ts`). Named or not sent: the reader
  // serves them only to a request that names one, on an account that switched its calendar on.
  "calendar_connection", "calendar", "calendar_event", "calendar_suggestion",
] as const) satisfies readonly RecordKind[];
const VALID_TYPES = new Set<EntityType>(VALID_TYPE_LIST);

/**
 * AND EVERY `EntityType` IS IN IT — the compile-time half, because this set has now lagged the
 * union twice and both times the symptom was silence: the filter drops an unknown token rather
 * than refusing it, so a mirror that asks for the missing type is answered with the rest of its
 * list and converges missing a whole kind of state. `tag` was the first (a desktop rail empty over
 * an account with several tags), `settings` the second. The proof stops being `true` the
 * moment a kind is added to the wire's union without being listed here, and the line below then
 * fails to compile naming the kind that was forgotten.
 */
type _SyncTypesComplete = Assert<Complete<RecordKind, typeof VALID_TYPE_LIST>>;

/** Parse `?types=a,b,c` → EntityType[], silently ignoring unknown tokens. */
function parseTypes(raw: string | null): EntityType[] | undefined {
  if (!raw) return undefined;
  const types = raw.split(",").map((t) => t.trim()).filter((t): t is EntityType => VALID_TYPES.has(t as EntityType));
  // A kind named twice would reach the service twice in the same query; keep the first order.
  return types.length > 0 ? [...new Set(types)] : undefined;
}

/**
 * How long a device-sync stamp is considered fresh enough not to rewrite. The throttle lives
 * in the UPDATE's own predicate, so however many horizon-reaching polls a device makes, the
 * row is written at most once per window. The session row `withSession` read carries the stamp,
 * so a poll inside the window sends neither UPDATE (see {@link stampDeviceSynced}).
 */
export const DEVICE_SYNC_STAMP_MIN_GAP_MS = 5 * 60_000;

/**
 * Stamp `devices.last_synced_at` (mail 0064) and `sessions.last_synced_at` (mail 0070) — what the
 * staleness alerts read. Only on the empty tail (no changes, `hasMore: false`, cursor unchanged):
 * both mirrors write their cursor only after the page commits, so a client presenting the horizon
 * cursor has durably applied everything below it — stamping any `hasMore: false` stamped the
 * final page before the client applied it. Two stamps, two watched populations: most installs are
 * deviceless on purpose (mail 0061), and the incident this exists for was such a desktop, wedged
 * for days while the device alert watched a population it was never in. Swallowed on failure,
 * fail-loud for the alert: a stamp that stops landing makes the alert fire, never sleep.
 *
 * NOT DUE ⇒ NOTHING SENT. The stamp only moves forward, so the value the session read returned is
 * never newer than the row's: when it is inside the window the session UPDATE's predicate refuses
 * anyway, and an unchanged poll costs the session read and the bounds read alone. The device stamp
 * rides the same gate, so it can land up to one window late for a device linked to the session
 * mid-window or after a failed device UPDATE; the stale alerts read days. A session never stamped
 * (`null`), or read without the field, stamps as before, and the predicates still decide
 * concurrent polls.
 */
export async function stampDeviceSynced(deps: ApiDeps): Promise<void> {
  const sessionId = deps.session?.sessionId;
  if (!sessionId) return;
  const last = deps.session?.lastSyncedAt;
  if (last instanceof Date && deps.now().getTime() - last.getTime() <= DEVICE_SYNC_STAMP_MIN_GAP_MS) return;
  try {
    const cutoff = new Date(deps.now().getTime() - DEVICE_SYNC_STAMP_MIN_GAP_MS);
    await deps.db.update(sessions)
      .set({ lastSyncedAt: deps.now() })
      .where(and(
        eq(sessions.id, sessionId),
        or(isNull(sessions.lastSyncedAt), lt(sessions.lastSyncedAt, cutoff)),
      ));
    // scoped-by: devices.id comes from the caller's own resolved session row (sessions.id = sessionId)
    await deps.db.update(devices)
      .set({ lastSyncedAt: deps.now() })
      .where(and(
        eq(devices.id, sql`(select ${sessions.deviceId} from ${sessions} where ${sessions.id} = ${sessionId})`),
        or(isNull(devices.lastSyncedAt), lt(devices.lastSyncedAt, cutoff)),
      ));
  } catch {
    /* bookkeeping only — see the failure posture above */
  }
}

function withCalendarProviders<T>(deps: ApiDeps, page: T) {
  const providers = deps.services?.calendar?.capabilityProviders;
  return providers ? { ...page, calendarCapabilityProviders: providers } : page;
}

export function committedTail(result: import("@ohmail/wire").SyncResponse, since?: string): boolean {
  return !result.hasMore && since !== undefined && result.cursor === since
    && result.changes.creates.length === 0 && result.changes.updates.length === 0
    && result.changes.moves.length === 0 && result.changes.deletes.length === 0;
}

/** §3 — the delta reader. A 410 (expired/malformed cursor) flows through withErrorEnvelope. */
export const syncRoutes: Route[] = [
  {
    method: "GET",
    pattern: "/sync",
    wire: true,
    relay: true,
    cost: "read",
    handler: async (req, deps) => {
      const url = new URL(req.url);
      const since = url.searchParams.get("since") ?? undefined;
      const limit = pagingNumber(url.searchParams.get("limit"));
      const types = parseTypes(url.searchParams.get("types"));
      // `peek=1`: a SIDE READ — a returning copy's early ask for one kind (its triage states) ahead
      // of its replay. Its empty answer says that kind did not change, not that the copy holds the
      // account, so it never stamps the device caught up. Only a request that says so is one: every
      // other ask, filtered or not and from any client of any age, stamps exactly as it always has.
      const peek = url.searchParams.get("peek") === "1";
      // `calendarFacts=1`: the status facts of each calendar change (the retry clock on a mark, the
      // provider's settlement on a record). A closed set at the read, here and at the three doors below:
      // exactly `1` asks, and a request that does not ask is built as it always was.
      const calendarFacts = url.searchParams.get("calendarFacts") === "1";

      const calendar = deps.services?.calendar;
      const result = await sync(deps).getChanges(serviceContext(deps, req), {
        since,
        ...(limit !== undefined && !Number.isNaN(limit) ? { limit } : {}),
        ...(types ? { types } : {}),
        ...(calendar ? { calendar } : {}),
        ...(calendar && calendarFacts ? { calendarFacts } : {}),
      });
      // The COMMITTED horizon is the stamp's whole meaning: only the empty tail — the client
      // presenting a cursor that is already the horizon — proves a committed drain. A page
      // mid-backlog, and the final page itself (handed over but not yet applied), stamp nothing.
      if (!peek && committedTail(result, since)) await stampDeviceSynced(deps);
      return answer<"GET /sync">()(withCalendarProviders(deps, result), { headers: { [BODY_PRELOAD_LIMIT_HEADER]: String(BODY_PRELOAD_IDS_MAX) } });
    },
  },
  /**
   * The bootstrap reader. `SyncService.getSnapshot` documents the shape and the consistency
   * argument; this handler parses two query parameters. `cost: "read"` for `GET /sync`'s reason:
   * rows already stored for the caller's own account, no socket, no model — it reads more of them
   * than most routes, and `cost` classifies what a handler causes, not how much of the caller's
   * own data returns (`GET /consent/seed` is the precedent, per the spend census). The account
   * comes from the session; there is no account parameter to get wrong. Two segments, so it can
   * never shadow `/sync` — the router matches on segment count first.
   */
  {
    method: "GET",
    pattern: "/sync/snapshot",
    wire: true,
    relay: true,
    cost: "read",
    handler: async (req, deps) => {
      const url = new URL(req.url);
      const cursor = url.searchParams.get("cursor") ?? undefined;
      const limit = pagingNumber(url.searchParams.get("limit"));
      const calendar = deps.services?.calendar;
      // `?phase=tail` — the labeled tail alone, for a client re-hydrating mail its own retention
      // policy once evicted. A CLOSED SET AT THE READ, which is where `input-bounds-census` asks
      // for a caller-chosen value's bound: anything else is the ordinary walk, the safe direction
      // for a parameter a future client might spell differently. `?phase=calendar` — the
      // calendar's phase alone — is a word only where a composition keeps a calendar.
      const asked = url.searchParams.get("phase");
      const phase = asked === "tail" ? "tail" as const : asked === "calendar" && calendar ? "calendar" as const : undefined;
      // The kinds named, read only for the calendar's gate; the mail phases serve every kind as before.
      const types = calendar ? parseTypes(url.searchParams.get("types")) : undefined;
      const span = phase === "calendar" ? namedCalendarSpan(url.searchParams.get("from"), url.searchParams.get("to")) : undefined;
      const calendarFacts = url.searchParams.get("calendarFacts") === "1";

      const context = serviceContext(deps, req);
      const result = await sync(deps).getSnapshot(context, {
        ...(cursor ? { cursor } : {}),
        ...(limit !== undefined && !Number.isNaN(limit) ? { limit } : {}),
        ...(phase ? { phase } : {}),
        ...(types ? { types } : {}),
        ...(calendar ? { calendar } : {}),
        ...(calendar && calendarFacts ? { calendarFacts } : {}),
        ...(span ? { span } : {}),
      });
      const response = answer<"GET /sync/snapshot">()(result);
      response.headers.set(BODY_PRELOAD_LIMIT_HEADER, String(BODY_PRELOAD_IDS_MAX));
      // On this door the browser's storage scope identifies a pairing. The snapshot names the
      // account that supplied its rows, from the same authenticated context that read them.
      if (deps.hello?.flavor === "desktop-host" && context.accountId) {
        response.headers.set("x-ohmail-mirror-account", context.accountId);
      }
      return response;
    },
  },
  /**
   * "Pull new mail" — ring the worker's doorbell now. The client pull gestures drain the mirror,
   * which cannot make the worker look at IMAP sooner; this stamps `sync_requested_at` for every
   * connected mailbox (the rate limit lives in that UPDATE's predicate), the worker's ~3 s kick
   * scan wakes those runtimes, and the cycle serves one bounded batch out of turn. `cost:
   * "work"`: worker-side IMAP work — lighter than a resync, but the boundary is not a tariff. The
   * answer carries each mailbox's own effective request instant at the database's clock — the
   * honest-settle baseline. Per mailbox and single-clock: one scalar overshoots a mailbox with a
   * young standing request, and host-clock comparison inherits skew.
   */
  {
    method: "POST",
    pattern: "/sync/pull",
    wire: true,
    relay: true,
    cost: "work",
    replay: "state",
    handler: async (req, deps) => {
      const result = await mailbox(deps).requestPull(serviceContext(deps, req));
      return answer<"POST /sync/pull">()(result, { status: 202 });
    },
  },
];

/** Separate URLs keep an older server from treating a calendar-only request as a mail read. */
export const calendarSyncRoutes: Route[] = [
  {
    method: "GET",
    pattern: "/calendar/sync",
    wire: true,
    relay: true,
    cost: "read",
    handler: async (req, deps) => {
      const query = new URL(req.url).searchParams;
      const since = query.get("since") ?? undefined;
      const limit = pagingNumber(query.get("limit"));
      const result = await sync(deps).getChanges(serviceContext(deps, req), {
        since, limit, calendar: deps.services?.calendar, calendarOnly: true,
        ...(query.get("calendarFacts") === "1" ? { calendarFacts: true } : {}),
      });
      if (!result.hasMore && since === result.cursor) await stampDeviceSynced(deps);
      return answer<"GET /calendar/sync">()(withCalendarProviders(deps, result));
    },
  },
  {
    method: "GET",
    pattern: "/calendar/sync/snapshot",
    wire: true,
    relay: true,
    cost: "read",
    handler: async (req, deps) => {
      const query = new URL(req.url).searchParams;
      const cursor = query.get("cursor") ?? undefined;
      const limit = pagingNumber(query.get("limit"));
      const span = namedCalendarSpan(query.get("from"), query.get("to"));
      return answer<"GET /calendar/sync/snapshot">()(await sync(deps).getSnapshot(serviceContext(deps, req), {
        cursor, limit, span: span ?? undefined, calendar: deps.services?.calendar, calendarOnly: true,
        ...(query.get("calendarFacts") === "1" ? { calendarFacts: true } : {}),
      }));
    },
  },
];
