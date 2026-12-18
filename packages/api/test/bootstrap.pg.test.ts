import { afterAll, beforeAll, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { apiRoutes, createApp, type ApiDeps, type Route } from "@trafficflow/api";
import { calendarRoutes } from "@trafficflow/api/calendar";
import { bindDb, readFlightOf, sessions, recordChange, mailboxCredentials } from "@trafficflow/db";
import { createPolicyStatement } from "@trafficflow/db/admin";
import { API_ROLE, WORKER_ROLE, READER_SCHEMA, LOCK_READERS, makePooledDb, acquireCeilingHandle, closePooledDbs, lockedTables, policiesFor, policyList, readerStatement, makeOwnedDb } from "@trafficflow/db/cloud";
import { MIGRATED_DB_SETUP_BUDGET_MS, MIGRATED_DB_TEARDOWN_BUDGET_MS, throwawayDb } from "@trafficflow/db/testing";
import { calendarFeed } from "@trafficflow/services/calendar";
import { makeDeps, perRequest, req, seedSession, seedMailbox, seedRule } from "./helpers.js";

const fixture = throwawayDb("web_start");
let pool: ReturnType<typeof makeOwnedDb>;
let runtime: typeof pool;
let rig: Awaited<ReturnType<typeof makeDeps>>;
const now = new Date();
const routes = [...apiRoutes, ...calendarRoutes];
beforeAll(async () => {
  await fixture.createFromTemplate();
  pool = makeOwnedDb(fixture.url, { role: "api" });
    const ddl = (statement: string) => pool.db.execute(sql.raw(statement));
    // PostgreSQL roles are cluster-wide. Keep their credentials and attributes untouched.
    for (const role of [API_ROLE, WORKER_ROLE]) {
      await ddl(`do $$ begin create role ${role} nologin; exception when duplicate_object then null; end $$`);
    }
    await ddl(`grant select, insert, update, delete on all tables in schema public to ${API_ROLE}`);
    await ddl(`create schema ${READER_SCHEMA}`);
    for (const reader of LOCK_READERS) await ddl(readerStatement(reader));
    for (const policy of policiesFor(policyList(), new Set([API_ROLE, WORKER_ROLE]))) {
      await ddl(createPolicyStatement(policy));
    }
    for (const table of lockedTables()) {
      await ddl(`alter table public."${table}" enable row level security`);
      await ddl(`alter table public."${table}" force row level security`);
    }
    const url = new URL(fixture.url);
    url.searchParams.set("options", `-c role=${API_ROLE}`);
    runtime = makeOwnedDb(url.toString(), { role: "api" });
    const [role] = await runtime.db.execute(sql`
      select current_user = ${API_ROLE} and not rolsuper and not rolbypassrls as restricted
      from pg_roles where rolname = current_user
    `);
    expect(role?.restricted).toBe(true);
  rig = await makeDeps(now, {}, { db: pool.db });
}, MIGRATED_DB_SETUP_BUDGET_MS);
afterAll(async () => {
  await closePooledDbs();
  await runtime?.close();
  await pool?.close();
  await fixture.drop();
}, MIGRATED_DB_TEARDOWN_BUDGET_MS);

function client(bearer: string, table = routes, refused = false, db = runtime.db) {
  const app = createApp(table);
  return async (path = "/bootstrap?v=1", signal?: AbortSignal) => app.handle(new Request(req("GET", path, {
    bearer, headers: { "if-none-match": "*", "x-ohmail-accepts": "account_erased" },
  }), { signal }), perRequest({
    ...rig.deps, db, requireVerifiedForProduct: true,
    bootstrap: { off: [] },
    hello: {
      flavor: "managed", needsSetup: false,
      auth: { password: true, totp: true, webauthn: true, publicSignup: false },
      features: { sse: false, staging: false, ai: false, pairing: false, remoteImages: false, scheduleFiles: false },
    },
    services: {
      ...rig.deps.services, calendar: calendarFeed,
      ...(refused ? { entitlementsPort: { access: async () => ({ ok: false, reason: "payment_required" }) } } : {}),
    } as ApiDeps["services"],
  }));
}
const sections = new Map([
  ["/auth/session", "session"], ["/hello", "hello"], ["/account/access", "access"],
  ["/sync/snapshot", "mail.mirror.page"], ["/mailboxes", "mail.mailboxes"], ["/consent", "consent"],
  ["/calendar/settings", "calendar.settings"], ["/screener", "mail.screener.list"],
  ["/screener/unscreened", "mail.screener.unscreened"], ["/screener/auto-filed", "mail.screener.autoFiled"],
  ["/account/ai", "mail.ai"], ["/organizer-requests", "mail.organizer"], ["/away-responder", "mail.away"],
  ["/account/screening", "mail.screening"], ["/consent/seed", "mail.seed"],
]);
const query = new Map([["/account/screening", "?needsAction=1"], ["/sync/snapshot", "?limit=40"], ["/screener", "?limit=200&live=1"]]);

it.each(["full", "calendar", "enrollment", "unverified", "refused", "revoked", "erased"])(
  "never widens a %s session and matches each mounted read", async (kind) => {
    const person = await seedSession(pool.db, { now, ...(kind === "calendar" ? { token: "cal." + crypto.randomUUID() } : {}), emailVerified: kind !== "unverified",
      revokedAt: kind === "revoked" ? now : null, scope: kind === "enrollment" ? "enrollment" : "full" });
    if (kind === "calendar") await pool.db.update(sessions).set({ scope: "calendar" }).where(eq(sessions.id, person.sessionId));
    if (kind === "erased") await pool.db.delete(sessions).where(eq(sessions.id, person.sessionId));
    const get = client(person.token, routes, kind === "refused");
    const res = await get();
    const expected = ({ calendar: 403, enrollment: 403, revoked: 401, erased: 401, refused: 402 } as Record<string, number>)[kind] ?? 200;
    expect(res.status).toBe(expected);
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(res.headers.has("etag")).toBe(false);
    const raw = await res.text();
    expect(raw.includes(person.token)).toBe(false);
    const body = raw ? JSON.parse(raw) : {};
    if (kind === "revoked") expect(raw).toBe("");
    if (res.ok) expect(body.failed).toEqual([]);
    for (const route of routes.filter(r => r.method === "GET" && sections.has(r.pattern))) {
      const direct = await get(route.pattern + (query.get(route.pattern) ?? ""));
      const name = sections.get(route.pattern)!;
      const value = name.split(".").reduce((a, k) => a?.[k], body);
      if (!res.ok || !direct.ok) expect(value, name).toBeUndefined();
      else {
        const text = await direct.text();
        expect(value, name).toEqual(JSON.parse(text));
        expect(JSON.stringify(value) === text, name).toBe(true);
      }
    }
  });
function replacing(path: string, run: (deps: ApiDeps) => Promise<void>) {
  return routes.map(route => route.method !== "GET" || route.pattern !== path ? route : {
    ...route, handler: async (...args: Parameters<Route["handler"]>) => { await run(args[1]); return route.handler(...args); },
  } as Route);
}
it("contains a failed statement at its savepoint", async () => {
  const person = await seedSession(pool.db, { now });
  const get = client(person.token, replacing("/consent", async deps => { await deps.db.execute(sql`select 1/0`); }));
  const res = await get();
  expect(res.status).toBe(200);
  const body = await res.json();
  expect(body.failed).toEqual(["consent"]);
  expect(body.consent).toBeUndefined();
  expect(body.calendar.settings).toEqual(await (await get("/calendar/settings")).json());
  expect(body.mail.mailboxes).toEqual(await (await get("/mailboxes")).json());
});
it("reads the head before the first section and preserves a concurrent change in the next delta", async () => {
  const person = await seedSession(pool.db, { now });
  const mailboxId = await seedMailbox(pool.db, person);
  const change = () => pool.db.transaction(tx => recordChange(tx, {
    accountId: person.accountId, entityType: "mailbox", entityId: mailboxId, op: "delete", meta: null,
  }));
  await change();
  const get = client(person.token, replacing("/auth/session", async () => { await change(); }));
  const res = await get();
  expect(res.status).toBe(200);
  const { seq } = await res.json();
  expect(seq).toBe("1");
  const next = await (await get("/sync?since=" + Buffer.from(seq).toString("base64url"))).json();
  expect(next.changes.deletes).toHaveLength(1);
  expect(next.changes.deletes[0].id).toBe(mailboxId);
});
it("ends a slow required section at the read deadline", async () => {
  const person = await seedSession(pool.db, { now });
  let backendLimit = 0;
  const get = client(person.token, replacing("/auth/session", async d => {
    const [row] = await d.db.execute(sql`select extract(epoch from current_setting('statement_timeout')::interval) * 1000 as ms`);
    backendLimit = Number(row?.ms);
    await d.db.execute(sql`select pg_sleep(8)`);
  }));
  const start = Date.now();
  const res = await get();
  expect(res.status).toBe(503);
  expect(backendLimit).toBeGreaterThan(0);
  expect(backendLimit).toBeLessThanOrEqual(4000);
  expect(Date.now() - start).toBeLessThan(5500);
  expect(res.headers.get("cache-control")).toContain("no-store");
}, 10000);
it("refuses a write with both the ordinary and explicit read-only flight", async () => {
  const person = await seedSession(pool.db, { now });
  const db = bindDb(runtime.db, { account: person.accountId });
  for (const options of [undefined, { accessMode: "read only" } as const]) {
    const flight = readFlightOf(db, options)!;
    await expect(flight.transaction(tx => tx.execute(sql`delete from sessions where false`))).rejects.toThrow(/read.only/i);
  }
});

it("isolates two mailbox lists under forced row security", async () => {
  const a = await seedSession(pool.db, { now });
  const b = await seedSession(pool.db, { now });
  const other = await seedMailbox(pool.db, a);
  const mine = await seedMailbox(pool.db, b);
  const res = await client(b.token)();
  expect(res.status).toBe(200);
  const text = await res.text();
  expect(text.includes(a.accountId) || text.includes(other)).toBe(false);
  expect(JSON.parse(text).mail.mailboxes.items.map((item: { id: string }) => item.id)).toEqual([mine]);
});
it("rejects a handle without its session binding", async () => {
  const person = await seedSession(pool.db, { now });
  const get = client(person.token, replacing("/bootstrap", async deps => {
    deps.db = bindDb(runtime.db, { account: null });
  }));
  expect((await get()).status).toBe(503);
});

it("answers a busy pool at the session ceiling and recovers after it clears", async () => {
  const person = await seedSession(pool.db, { now });
  const url = new URL(fixture.url);
  url.searchParams.set("options", `-c role=${API_ROLE}`);
  const db = makePooledDb(url.toString(), { max: 2 });
  const fast = acquireCeilingHandle(db, 250);
  const held = Promise.withResolvers<void>();
  const both = Promise.withResolvers<void>();
  let count = 0;
  const holders = Promise.all([1, 2].map(() => db.transaction(async () => {
    if (++count === 2) both.resolve();
    await held.promise;
  })));
  try {
    await both.promise;
    let acquisitions = 0;
    const before = Date.now();
    const response = await createApp(routes).handle(req("GET", "/bootstrap?v=1", { bearer: person.token }), perRequest({
      ...rig.deps, db, bootstrap: { off: [] }, sessionDb: () => { acquisitions += 1; return bindDb(fast, { account: null }); },
    }));
    expect(response.status).toBe(503);
    expect(acquisitions).toBe(1);
    expect((await response.clone().json()).error.code).toBe("db_busy");
    expect(Date.now() - before).toBeLessThan(1500);
    expect(response.headers.get("cache-control")).toContain("no-store");
  } finally {
    held.resolve();
    await holders;
  }
  const recovered = await createApp(routes).handle(req("GET", "/auth/session", { bearer: person.token }), perRequest({ ...rig.deps, db }));
  expect(recovered.status).toBe(200);
});

it("keeps the large start within the separate responses and excludes stored credentials", async () => {
  const person = await seedSession(pool.db, { now });
  const ids = [];
  for (let i = 0; i < 64; i++) ids.push(await seedMailbox(pool.db, person));
  const planted = crypto.randomUUID();
  await pool.db.insert(mailboxCredentials).values({
    accountId: person.accountId, mailboxId: ids[0]!, transport: "imap", secretEnc: planted, keyVersion: 1,
  });
  for (let i = 0; i < 200; i++) await seedRule(pool.db, { ...person, match: "rule-" + i + "@example.invalid" });
  const get = client(person.token);
  async function measure(res: Response) {
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text.includes(planted) || text.includes(person.token)).toBe(false);
    const headers = Array.from(res.headers, ([key, value]) => key + ": " + value + "\r\n").join("");
    return { bytes: Buffer.byteLength(text + headers), payload: Buffer.byteLength(text), data: JSON.parse(text) };
  }
  let separate = 0;
  let payload = 0;
  for (const path of [...sections.keys(), ...ids.map(id => "/mailboxes/" + id + "/profile-import")]) {
    const single = await measure(await get(path + (query.get(path) ?? "")));
    separate += single.bytes;
    payload += single.payload;
  }
  const sizes = [];
  for (let n = 0; n < 10; n++) {
    const start = await measure(await get());
    expect(start.data.failed).toEqual([]);
    expect(start.data.mail.mailboxes.items).toHaveLength(ids.length);
    expect(start.bytes).toBeLessThanOrEqual(separate);
    sizes.push(start.payload);
  }
  console.info("large response bytes", { p95: Math.max(...sizes), separate, payload });
}, 60000);

it("bounds the flight without a timeout statement for every section read", async context => {
  const [support] = await pool.db.execute(sql`select current_setting('shared_preload_libraries') like '%pg_stat_statements%' as enabled`);
  if (!support?.enabled) return context.skip();
  await pool.db.execute(sql`create extension if not exists pg_stat_statements`);
  const person = await seedSession(pool.db, { now });
  const count = async () => {
    const [row] = await pool.db.execute(sql`
      select coalesce(sum(calls), 0)::int as n from pg_stat_statements
      where dbid = (select oid from pg_database where datname = current_database())
        and query like 'select set_config%current_setting%'
    `);
    return Number(row?.n);
  };
  const before = await count();
  const res = await client(person.token)();
  expect(res.status).toBe(200);
  const timeouts = await count() - before;
  expect(timeouts).toBeGreaterThan(0);
  expect(timeouts).toBeLessThan(10);
});

it("takes the account share lock again on ordinary screening after a start", async context => {
  const [support] = await pool.db.execute(sql`select current_setting('shared_preload_libraries') like '%pg_stat_statements%' as enabled`);
  if (!support?.enabled) return context.skip();
  await pool.db.execute(sql`create extension if not exists pg_stat_statements`);
  const person = await seedSession(pool.db, { now });
  const app = createApp(routes);
  const deps = perRequest({
    ...rig.deps, db: runtime.db, bootstrap: { off: [] },
    hello: {
      flavor: "managed", needsSetup: false,
      auth: { password: true, totp: true, webauthn: true, publicSignup: false },
      features: { sse: false, staging: false, ai: false, pairing: false, remoteImages: false, scheduleFiles: false },
    },
  });
  const ask = (path: string) => app.handle(req("GET", path, { bearer: person.token }), deps);
  const count = async () => {
    const [row] = await pool.db.execute(sql`
      select coalesce(sum(calls), 0)::int as n from pg_stat_statements
      where dbid = (select oid from pg_database where datname = current_database())
      and query ilike '%accounts%for share%' and query not ilike '%pg_stat_statements%'
    `);
    return Number(row?.n);
  };
  expect((await ask("/bootstrap?v=1")).status).toBe(200);
  const before = await count();
  expect((await ask("/account/screening?needsAction=1")).status).toBe(200);
  expect(await count()).toBeGreaterThan(before);
});

it("sets a one second database ceiling for the page alone", async () => {
  const person = await seedSession(pool.db, { now });
  let limit = 0;
  const get = client(person.token, replacing("/auth/session", async deps => {
    const [row] = await deps.db.execute(sql`select extract(epoch from current_setting('statement_timeout')::interval) * 1000 as ms`);
    limit = Number(row?.ms);
  }));
  expect((await get("/bootstrap?v=1&part=page")).status).toBe(200);
  expect(limit).toBeGreaterThan(0);
  expect(limit).toBeLessThanOrEqual(1000);
});

it("frees the only reservation on disconnect before the page deadline", async () => {
  const person = await seedSession(pool.db, { now });
  const url = new URL(fixture.url);
  url.searchParams.set("options", `-c role=${API_ROLE}`);
  url.searchParams.set("application_name", "start_disconnect");
  const db = makePooledDb(url.toString(), { max: 1 });
  const next = acquireCeilingHandle(db, 500);
  const started = Promise.withResolvers<void>();
  const get = client(person.token, replacing("/auth/session", async deps => {
    await deps.db.execute(sql`select 1`);
    started.resolve();
    await deps.db.execute(sql`select pg_sleep(5)`);
  }), false, db);
  const controller = new AbortController();
  const response = get("/bootstrap?v=1&part=page", controller.signal);
  await Promise.race([started.promise, response.then(() => { throw Error("Did not enter the flight"); })]);
  controller.abort();
  try {
    const [row] = await next.execute(sql`select 1 as available`);
    expect(row?.available).toBe(1);
  } finally {
    expect((await response).status).toBe(503);
  }
}, 10000);
