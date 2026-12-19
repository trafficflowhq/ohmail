import { assertBinding, readFlightOf } from "@trafficflow/db";
import type { BootstrapAnswer, BootstrapMirror, SyncResponse } from "@ohmail/wire";
import type { ApiDeps } from "../deps.js";
import { pagingNumber } from "../query-bounds.js";
import { withSessionAcquireCeiling } from "../middleware.js";
import { answer, errorResponse, type Refused } from "../responses.js";
import { accessRefusedMayReach, unverifiedMayReach, type Route } from "../router.js";
import { readSeqAndSession } from "../wait-baseline.js";
import { committedTail, stampDeviceSynced, VALID_TYPE_LIST } from "./sync.js";

export const BOOTSTRAP_PAGE_MAX = 40;

type Mail = NonNullable<BootstrapAnswer["mail"]>;
type Bound = ApiDeps["db"];
const unavailable = () => errorResponse("unavailable", 503, "The first page is unavailable.");

/**
 * Use the mounted GET handler, including its encoder, with the original authenticated context.
 * A full session has passed the read gate. Fail closed if an old route goes away or acquires a
 * stronger gate. No sub-request, session lookup or transport runs here.
 */
async function section<T>(req: Request, deps: ApiDeps, path: string, id?: string): Promise<T> {
  const url = new URL(path, req.url);
  const route = deps.bootstrap?.routes?.find(r => r.method === "GET" && r.pattern === url.pathname);
  if (!route || !unverifiedMayReach(route.cost) || (!accessRefusedMayReach(route) && route.cost !== "read")
    || route.options?.stepUp || route.options?.credentialLookup || route.options?.provider
    || route.options?.middleware?.some(m => m !== withSessionAcquireCeiling)) throw unavailable();
  const res = await route.handler(new Request(url, { headers: req.headers }), deps, id ? { id } : {});
  if (res.status !== 200) throw res;
  return res.json();
}

async function firstMirror(req: Request, deps: ApiDeps, since: string | null, limit: number): Promise<BootstrapMirror> {
  const types = VALID_TYPE_LIST.join(",");
  if (since === null) {
    return { mode: "snapshot", page: await section(req, deps, `/sync/snapshot?limit=${limit}&types=${types}`) };
  }
  try {
    // The ordinary empty-tail stamp is made on the request handle after commit.
    const path = `/sync?since=${encodeURIComponent(since)}&limit=${limit}&types=${types}&peek=1`;
    const page = await section<SyncResponse>(req, deps, path);
    return { mode: "delta", page };
  } catch (err) {
    if (err && typeof err === "object" && "code" in err && err.code === "cursor_expired") return { mode: "restart" };
    throw err;
  }
}

async function database(req: Request, deps: ApiDeps, since: string | null, limit: number, deadline: number) {
  const account = deps.session!.accountId;
  const flight = readFlightOf(deps.db, { deadline, accessMode: "read only" }, req.signal);
  const read = async (db: Bound) => {
    assertBinding(db, account);
    const head = await readSeqAndSession(db, account, deps.session!.sessionId);
    if (!head.live) throw errorResponse("unauthorized", 401, "Sign in again.");
    const seq = String(head.seq);
    const bound = { ...deps, db, readOnlyFlight: true };
    const session = await section<BootstrapAnswer["session"]>(req, bound, "/auth/session");
    if (session.scope !== "full" || session.user.accountId !== account) throw unavailable();
    const setup = bound.hello?.needsSetup;
    const descriptor = bound.hello && typeof setup === "function"
      ? { ...bound.hello, needsSetup: () => setup(db) } : bound.hello;
    const hello = await section<BootstrapAnswer["hello"]>(req, { ...bound, hello: descriptor }, "/hello");
    const mail: Mail | undefined = req.headers.get("x-ohmail-calendar-only") === "1" ? undefined
      : { mirror: await firstMirror(req, bound, since, limit) };
    const failed: string[] = [];
    const rev = { mailboxes: seq, consent: seq, settings: seq };
    // The browser uses its existing access gate. The route itself has already
    // passed the same spend gate as a direct mirror read.
    if (new URL(req.url).searchParams.get("part") === "page") {
      return { seq, session, hello, mail, failed, rev };
    }
    // Await each savepoint before opening another. A failed statement aborts its whole scope.
    async function optional<T>(name: string, get: (d: ApiDeps) => Promise<T>): Promise<T | undefined> {
      const started = Date.now();
      if (!deps.bootstrap!.off.includes(name)) {
        try {
          return flight ? await db.transaction(tx => get({ ...bound, db: tx as unknown as Bound })) : await get(bound);
        } catch (err) {
          const category = err instanceof Response ? "refused" : err instanceof TypeError ? "type" : "error";
          deps.logger?.warn("bootstrap_section", { section: name, category, elapsedMs: Date.now() - started });
          if (Date.now() >= deadline) throw unavailable();
        }
      }
      failed.push(name);
      return undefined;
    }
    const consent = await optional("consent", d => section<BootstrapAnswer["consent"]>(req, d, "/consent"));
    const calendar = deps.services?.calendar ? await optional("calendar", async d => ({
      settings: await section<NonNullable<BootstrapAnswer["calendar"]>["settings"]>(req, d, "/calendar/settings"),
    })) : undefined;
    if (mail) {
      const one = <K extends keyof Mail>(name: K, path: string) =>
        optional(name, d => section<Mail[K]>(req, d, path));
      mail.mailboxes = await one("mailboxes", "/mailboxes");
      mail.screener = await optional<NonNullable<Mail["screener"]>>("screener", async d => ({
        list: await section(req, d, "/screener?limit=200&live=1"),
        unscreened: await section(req, d, "/screener/unscreened"),
        autoFiled: await section(req, d, "/screener/auto-filed"),
      }));
      mail.ai = await one("ai", "/account/ai");
      mail.organizer = await one("organizer", "/organizer-requests");
      mail.away = await one("away", "/away-responder");
      mail.screening = await one("screening", "/account/screening?needsAction=1");
      const zone = req.headers.get("x-ohmail-reader-zone");
      if (zone) mail.timeline = await one("timeline", "/messages/timeline?zone=" + encodeURIComponent(zone));
      if (!consent || consent.seedConfirmedAt === null) mail.seed = await one("seed", "/consent/seed");
      const boxes = mail.mailboxes?.items;
      if (boxes?.length) mail.profiles = await optional("profiles", async d => {
        const profiles: NonNullable<Mail["profiles"]> = {};
        for (const box of boxes) profiles[box.id] = await section(req, d, "/mailboxes/:id/profile-import", box.id);
        return profiles;
      });
    }
    return { seq, session, hello, mail, consent, calendar, failed, rev };
  };
  return flight ? flight.transaction(tx => read(tx as unknown as Bound)) : read(deps.db);
}

export const bootstrapRoutes: Route[] = [{
  method: "GET", pattern: "/bootstrap", cost: "read", relay: false, wire: true,
  options: { middleware: [withSessionAcquireCeiling] },
  handler: async (req, deps) => {
    const query = new URL(req.url).searchParams;
    if (query.get("v") !== "1") return errorResponse("unsupported_version", 400, "Unsupported start version.");
    // Versions can roll independently. A snapshot includes every mail kind, so a
    // narrower request cannot safely consume this server's page.
    const kinds = query.get("types")?.split(",");
    if (kinds && (kinds.length !== VALID_TYPE_LIST.length || !VALID_TYPE_LIST.every(kind => kinds.includes(kind)))) {
      return errorResponse("unsupported_version", 400, "Unsupported record types.");
    }
    const limit = pagingNumber(query.get("limit")) ?? (query.has("limit") ? 0 : BOOTSTRAP_PAGE_MAX);
    if (!Number.isInteger(limit) || limit < 1 || limit > BOOTSTRAP_PAGE_MAX) return errorResponse("validation_failed", 400, "Invalid page size.");
    const since = query.get("since");
    const page = query.get("part") === "page";
    const budget = page ? 1000 : 4000;
    const started = Date.now();
    const deadline = started + budget;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      assertBinding(deps.db, deps.session!.accountId);
      if (req.signal.aborted) throw unavailable();
      const [data, access] = await Promise.race([
        Promise.all([
          database(req, deps, since, limit, deadline),
          page ? undefined : section<{ metered: false } | { metered: true; access: "open" | "refused" }>(req, deps, "/account/access"),
        ] as const),
        new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(unavailable()), budget); }),
      ]);
      if (access?.metered && access.access !== "open") {
        return errorResponse("subscription_required", 402, "This account is not active.");
      }
      if (req.signal.aborted) throw unavailable();
      const mirror = data.mail?.mirror;
      if (mirror?.mode === "delta" && committedTail(mirror.page, since ?? undefined)) await stampDeviceSynced(deps);
      return answer<"GET /bootstrap">()({
        v: 1, ...data, ...(page ? { part: "page" as const } : { access: access as BootstrapAnswer["access"] }),
      });
    } catch (err) {
      deps.logger?.warn("bootstrap_fallback", {
        category: Date.now() >= deadline ? "deadline" : err instanceof Response ? "refused" : "error",
        elapsedMs: Date.now() - started,
      });
      return err instanceof Response && [401, 402, 403].includes(err.status) ? err as Refused : unavailable();
    } finally {
      clearTimeout(timeout);
    }
  },
}];
