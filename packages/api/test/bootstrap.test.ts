import { silentLogger } from "@trafficflow/core/mail";
import { beforeAll, expect, it } from "vitest";
import { apiRoutes, createApp, type HelloConfig } from "@trafficflow/api";
import { calendarRoutes } from "@trafficflow/api/calendar";
import { calendarFeed } from "@trafficflow/services/calendar";
import { makeDeps, perRequest, req, seedSession } from "./helpers.js";

const app = createApp([...apiRoutes, ...calendarRoutes]);
const hello: HelloConfig = {
  flavor: "managed", needsSetup: false,
  auth: { password: true, totp: true, webauthn: true, publicSignup: false },
  features: { sse: false, staging: false, ai: false, pairing: false, remoteImages: false, scheduleFiles: false },
};
let rig: Awaited<ReturnType<typeof makeDeps>>;
let bearer: string;
beforeAll(async () => {
  rig = await makeDeps();
  bearer = (await seedSession(rig.db, { now: rig.clock.now() })).token;
});
function start(query = "v=1", headers: Record<string, string> = {}, off: string[] | null = []) {
  return app.handle(req("GET", "/bootstrap?" + query, { bearer, headers }), perRequest({
    ...rig.deps, db: rig.db, hello, services: { ...rig.deps.services, calendar: calendarFeed },
    bootstrap: off === null ? undefined : { off },
  }));
}
it("refuses unknown versions and never validates a cached answer", async () => {
  const disabled = await start("v=1", {}, null);
  expect(disabled.status).toBe(404);
  expect(disabled.headers.get("cache-control")).toEqual((await app.handle(req("GET", "/missing"), perRequest({ ...rig.deps, db: rig.db }))).headers.get("cache-control"));
  const unknown = await start("v=2");
  expect(unknown.status).toBe(400);
  expect(unknown.headers.get("cache-control")).toContain("no-store");
  expect((await unknown.json()).error.code).toBe("unsupported_version");
  for (const limit of ["0", "41", "2.5"]) expect((await start("v=1&limit=" + limit)).status).toBe(400);
  const full = await start("v=1", { "if-none-match": "*" });
  expect(full.status).toBe(200);
  expect(full.headers.has("etag")).toBe(false);
  expect(full.headers.get("cache-control")).toBe("private, no-store");
  expect(await full.json()).toMatchObject({ v: 1, failed: [], mail: { mirror: { mode: "snapshot" } } });
});
it("omits mail when a full session asks only for its calendar", async () => {
  const response = await start("v=1", { "x-ohmail-calendar-only": "1" });
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body.mail).toBeUndefined();
  expect(body.calendar.settings).toBeDefined();
});
it("omits a disabled section and keeps the rest", async () => {
  const response = await start("v=1", {}, ["consent"]);
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body.failed).toEqual(["consent"]);
  expect(body.consent).toBeUndefined();
  expect(body.mail.mailboxes.items).toEqual([]);
});
it("refuses an unexpected account before reading a page", async () => {
  const response = await start("v=1", { "x-ohmail-expected-account": crypto.randomUUID() });
  expect(response.status).toBe(409);
  expect((await response.json()).error.code).toBe("session_mismatch");
});
it("asks a stale mirror to restart", async () => {
  const response = await start("v=1&since=999999");
  expect(response.status).toBe(200);
  expect((await response.json()).mail.mirror).toEqual({ mode: "restart" });
});

it("keeps the session body identical on the web without allowing relay", async () => {
  const { relayVerdict } = await import("../src/relay-allowlist.js");
  expect(relayVerdict("GET", "/bootstrap")).toBe("refuse");
  const res = await start();
  const direct = await app.handle(req("GET", "/auth/session", { bearer }), perRequest({ ...rig.deps, db: rig.db }));
  expect((await res.json()).session).toEqual(await direct.json());
});

it("returns the declared erasure verdict after deleting a paired account", async () => {
  const person = await seedSession(rig.db, { now: rig.clock.now(), lastTwofaAt: rig.clock.now() });
  const send = (method: string, path: string, body?: object, credential?: string) => app.handle(req(method, path, {
    bearer: credential, body: body && JSON.stringify(body), headers: { "x-ohmail-accepts": "account_erased" },
  }), perRequest({ ...rig.deps, db: rig.db, hello, bootstrap: { off: [] } }));
  const grant = "device-pair";
  const minted = await (await send("POST", "/pair", { grant, label: "Desk" }, person.token)).json();
  const paired = await (await send("POST", "/pair/redeem", { grant, token: minted.token })).json();
  expect((await send("DELETE", "/account", undefined, person.token)).status).toBe(200);
  const response = await send("GET", "/bootstrap?v=1", undefined, paired.tokens.accessToken);
  expect(response.status).toBe(410);
  expect(await response.json()).toMatchObject({ error: { code: "account_erased" } });
});

it.each(["GET", "POST"])("hides the disabled path from %s exactly like an unknown path", async method => {
  const get = async (path: string) => {
    const res = await app.handle(req(method, path, { bearer }), perRequest({ ...rig.deps, db: rig.db, hello }));
    return { status: res.status, headers: [...res.headers].filter(([name]) => name !== "x-request-id"), body: await res.text() };
  };
  expect(await get("/bootstrap")).toEqual(await get("/missing"));
});
it("keeps the screening fence on a subsequent ordinary read using the same dependencies", async () => {
  const deps = perRequest({ ...rig.deps, db: rig.db, hello, bootstrap: { off: [] } });
  const config = deps.bootstrap;
  const result = await app.handle(req("GET", "/bootstrap?v=1", { bearer }), deps);
  expect(result.status).toBe(200);
  const ordinary = await app.handle(req("GET", "/account/screening?needsAction=1", { bearer }), deps);
  expect(ordinary.status).toBe(200);
  expect(deps.bootstrap === config).toBe(true);
  expect(deps.readOnlyFlight).toBeUndefined();
});
it("rejects a page with an unsupported feed instead of silently widening it", async () => {
  expect((await start("v=1&types=future")).status).toBe(400);
});

it("returns only the session, capability and mirror before dashboard and fresh entitlement reads", async () => {
  const reads: string[] = [];
  const routes = apiRoutes.map(route => route.method === "GET" && route.pattern !== "/bootstrap" ? {
    ...route, handler: async (...args: Parameters<typeof route.handler>) => {
      reads.push(route.pattern);
      return route.handler(...args);
    },
  } : route);
  const result = await createApp(routes).handle(req("GET", "/bootstrap?v=1&part=page", { bearer }),
    perRequest({ ...rig.deps, db: rig.db, hello, bootstrap: { off: [] } }));
  expect(result.status).toBe(200);
  const page = await result.json();
  expect(reads).toEqual(["/auth/session", "/hello", "/sync/snapshot"]);
  expect(page.part).toBe("page");
  expect(page.access).toBeUndefined();
  expect(Object.keys(page.mail)).toEqual(["mirror"]);
});
it("reports only the failed section, category and elapsed time", async () => {
  const events: unknown[] = [];
  const marker = "synthetic private detail";
  const routes = apiRoutes.map(route => route.pattern === "/consent" ? {
    ...route, handler: async () => { throw new Error(marker); },
  } : route);
  const logger = { ...silentLogger, child() { return this; }, warn(event: string, fields: unknown) { events.push([event, fields]); } };
  const result = await createApp(routes).handle(req("GET", "/bootstrap?v=1", { bearer }),
    perRequest({ ...rig.deps, db: rig.db, hello, bootstrap: { off: [] }, logger }));
  expect(result.status).toBe(200);
  expect(events).toContainEqual(["bootstrap_section", { section: "consent", category: "error", elapsedMs: expect.any(Number) }]);
  expect(JSON.stringify(events)).not.toContain(marker);
});
