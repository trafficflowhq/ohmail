import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { readFileSync, rmSync } from "node:fs";
import { createServer as httpServer, request as forward } from "node:http";
import { createServer } from "node:https";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { apiRoutes, createApp } from "@trafficflow/api";
import { makeHttpServer } from "@trafficflow/core/adapters/http-host";
import { makeOwnedDb, type OwnedDb } from "@trafficflow/db/cloud";
import {
  MIGRATED_DB_SETUP_BUDGET_MS, MIGRATED_DB_TEARDOWN_BUDGET_MS, realPgAvailable, throwawayDb,
} from "@trafficflow/db/testing";
import { totpNow, type Db } from "@trafficflow/services";
import { createCloudSidecar } from "../apps/sidecar/src/cloud-engine.js";
import { ensureLanIdentity } from "../apps/sidecar/src/host-lan-tls.js";
import { freshDataDir } from "../apps/sidecar/test/_datadir.js";
import { authRuntime } from "../packages/api/test/auth-runtime.js";
import { makeDeps, req } from "../packages/api/test/helpers.js";

// Run with TF_APPROVAL_WEB=1 after a managed Next build with the same loopback TF_API_ORIGIN.
const enabled = process.env.TF_APPROVAL_WEB === "1";
const ground = throwawayDb("browser_signin");
const site = "https://ohmail.app";
const ip = "203.0.113.8";

async function managed(runtime: OwnedDb) {
  const app = createApp(apiRoutes);
  const { deps, clock } = await makeDeps(new Date(), { rpID: new URL(site).hostname, origin: [site] }, { db: runtime.db as unknown as Db });
  const handle = (request: Request) => {
    request.headers.set("x-forwarded-for", ip);
    return app.handle(request, {
      ...deps, hello: { ...deps.hello!, flavor: "managed" }, session: null, idempotency: null,
    });
  };
  const post = (path: string, data: object, bearer?: string) =>
    handle(req("POST", "/auth/" + path, { bearer, body: JSON.stringify(data) }));
  const email = "iris@mountain.example";
  const password = randomBytes(24).toString("base64url");
  const registration = await post("register", { email, password, displayName: "Iris", inviteCode: "INVITE-OK" });
  expect(registration.status).toBe(201);
  const { enrollmentToken } = await registration.json();
  const enrolled = await post("2fa/totp/enroll", {}, enrollmentToken);
  expect(enrolled.status).toBe(200);
  const { secret } = await enrolled.json();
  const active = await post("2fa/totp/activate", { code: totpNow(secret, clock.now()) }, enrollmentToken);
  expect(active.status).toBe(200);
  clock.advance(30_000);
  return { email, password, handle, code: () => totpNow(secret, clock.now()) };
}

async function startWeb() {
  const cwd = join(process.cwd(), "apps/webapp");
  const manifest = JSON.parse(readFileSync(join(cwd, ".next/routes-manifest.json"), "utf8"));
  const api = manifest.rewrites.afterFiles.find((r: { source: string }) => r.source === "/api/:path*");
  expect(api?.destination).toBe(process.env.TF_API_ORIGIN + "/:path*");
  const socket = httpServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const { port } = socket.address() as AddressInfo;
  await new Promise<void>(resolve => socket.close(() => resolve()));
  const cli = createRequire(join(cwd, "package.json")).resolve("next/dist/bin/next");
  const web = spawn(process.execPath, [cli, "start", "-p", String(port), "-H", "127.0.0.1"], {
    cwd, env: { ...process.env, NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1" }, stdio: "ignore",
  });
  return { port, web };
}

describe.skipIf(!enabled)("the built browser and desktop", () => {
  let admin: OwnedDb;
  let runtime: OwnedDb;

  beforeAll(async () => {
    expect(await realPgAvailable()).toBe(true);
    await ground.createFromTemplate();
    admin = makeOwnedDb(ground.url);
    runtime = await authRuntime(admin, ground.url);
  }, MIGRATED_DB_SETUP_BUDGET_MS);
  afterAll(async () => {
    await Promise.all([runtime?.close(), admin?.close()]);
    await ground.drop();
  }, MIGRATED_DB_TEARDOWN_BUDGET_MS);

  it("signs in with one factor and returns through the engine listener", async () => {
    const origin = new URL(process.env.TF_API_ORIGIN!);
    expect(origin.hostname).toBe("127.0.0.1");
    const { email, password, code, handle } = await managed(runtime);
    const api = makeHttpServer(handle, { bodyMaxBytes: 100_000, headersTimeoutMs: 5000, requestTimeoutMs: 10_000 });
    const dataDir = await freshDataDir("ohmail-browser-signin-");
    const tls = ensureLanIdentity(dataDir);
    if (tls.kind !== "identity") throw Error(tls.refusal.reason);
    const engine = await createCloudSidecar({
      dataDir, cloudUrl: origin.origin, handoffBase: origin.origin, address: null, keks: { 1: randomBytes(32) },
      identityPending: { doorFile: join(dataDir, "config.json") },
    });
    const call = (path: string, body: object) => engine.handle(new Request("http://sidecar/cloud/signin" + path, {
      method: "POST", headers: { authorization: "Bearer " + engine.sessionToken, "content-type": "application/json" },
      body: JSON.stringify(body),
    }));
    const { port: webPort, web } = await startWeb();
    const front = createServer(tls.identity, (request, response) => {
      const onward = forward({
        hostname: "127.0.0.1", port: webPort, path: request.url, method: request.method, headers: request.headers,
      }, answer => {
        response.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(response);
      });
      onward.on("error", () => response.writeHead(502).end());
      request.pipe(onward);
    });
    try {
      await expect.poll(() => fetch(`http://127.0.0.1:${webPort}/version`).then(r => r.ok, () => false),
        { timeout: 10_000 }).toBe(true);
      api.listen(Number(origin.port), origin.hostname);
      await once(api, "listening");
      front.listen(0, origin.hostname);
      await once(front, "listening");
      const { port } = front.address() as AddressInfo;
      const browser = await chromium.launch({
        args: [`--host-resolver-rules=MAP ohmail.app 127.0.0.1:${port},MAP * ~NOTFOUND,EXCLUDE 127.0.0.1`],
      });
      try {
        const page = await browser.newPage({ ignoreHTTPSErrors: true, locale: "en" });
        const result = await call("/approval", {});
        expect(result.status).toBe(200);
        const { approvalId, returnsProof } = await result.json();
        expect(returnsProof).toBe(true);
        const arrival = site + "/approve?request=" + approvalId;
        await page.goto(arrival);
        await page.locator("#login-email").fill(email);
        await page.locator("#login-pw").fill(password);
        await page.locator("#login-pw").press("Enter");
        await page.locator("#login-code").fill(code());
        await page.locator("#login-code").press("Enter");
        await page.getByRole("button", { name: "Confirm", exact: true }).click();
        await page.waitForURL(url => url.href === arrival + "#returned");
        expect((await call("", { approval: true })).status).toBe(200);
        await page.getByText("You can close this tab.").waitFor();
      } finally {
        await browser.close();
      }
    } finally {
      front.closeAllConnections();
      front.close();
      api.close();
      await engine.stop();
      web.kill();
      rmSync(dataDir, { recursive: true, force: true });
    }
  }, 50_000);
});
