import { randomBytes, randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { apiRoutes, createApp } from "@trafficflow/api";
import { FIXED_NOW, makeDeps, req, seedSession } from "../packages/api/test/helpers.js";
import { createCloudSidecar } from "../apps/sidecar/src/cloud-engine.js";
import { openApprovalReturn } from "../apps/sidecar/src/approval-return.js";
import { BASELINE_CSP } from "../apps/webapp/app/security-headers.js";
import { freshDataDir } from "../apps/sidecar/test/_datadir.js";

const base = "https://cloud.example";
const cloud = "https://ohmail.app";
const path = "/auth/desktop-approval";

it("hands a press through a same-tab redirect to the waiting engine alone", async () => {
  const { db, deps } = await makeDeps();
  const me = await seedSession(db, { now: FIXED_NOW, lastTwofaAt: FIXED_NOW });
  const app = createApp(apiRoutes);
  const handle = (request: Request) => app.handle(request, {
    ...deps, hello: { ...deps.hello!, flavor: "managed" }, session: null, idempotency: null,
  });
  const headers = { "x-forwarded-for": "203.0.113.8" };
  const dataDir = await freshDataDir("ohmail-approval-return-");
  const engine = await createCloudSidecar({
    dataDir, cloudUrl: base, handoffBase: base, address: null, keks: { 1: randomBytes(32) },
    identityPending: { doorFile: join(dataDir, "config.json") },
    fetchImpl: async (url, init) => {
      const request = new Request(url, init);
      request.headers.set("x-forwarded-for", headers["x-forwarded-for"]);
      return handle(request);
    },
  });
  const call = (method: string, route: string, data?: object) => engine.handle(new Request("http://sidecar" + route, {
    method, headers: { authorization: "Bearer " + engine.sessionToken, "content-type": "application/json" },
    body: JSON.stringify(data),
  }));
  const other = await openApprovalReturn();
  const browser = await chromium.launch({ args: ["--host-resolver-rules=MAP ohmail.app ~NOTFOUND"] });
  try {
    const start = "/cloud/signin/approval";
    const { approvalId, returnsProof } = await (await call("POST", start, {})).json();
    expect(returnsProof).toBe(true);
    expect((await (await call("GET", start)).json()).approvalId === approvalId).toBe(true);
    const read = () => handle(req("GET", path + "/" + approvalId, { bearer: me.token, headers }));
    const { proofReturn } = await (await read()).json();
    const returned = await handle(req("POST", path + "/" + approvalId + "/confirm", { bearer: me.token, headers, body: "{}" }));
    expect(returned.status).toBe(200);
    const { browserCode } = await returned.json();
    const poll = () => call("POST", "/cloud/signin", { approval: true });
    const waiting = await poll();
    expect(waiting.status).toBe(202);
    expect((await waiting.json()).browserCodeRequired).toBeUndefined();
    const script = await build({
      entryPoints: ["apps/webapp/app/(product)/approve/hand-over.ts"],
      bundle: true, format: "iife", globalName: "approval", write: false,
    });
    const page = await browser.newPage();
    const arrival = cloud + "/approve?request=" + approvalId;
    let referred = false;
    // Only our listener can be reached. The browser origin is served entirely in memory.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Fetch.enable", { patterns: [{ urlPattern: cloud + "/*" }] });
    cdp.on("Fetch.requestPaused", ({ requestId }) => {
      void cdp.send("Fetch.fulfillRequest", {
        requestId, responseCode: 200,
        responseHeaders: [
          { name: "Content-Type", value: "text/html" },
          { name: "Content-Security-Policy", value: BASELINE_CSP },
          { name: "Referrer-Policy", value: "no-referrer" },
        ],
        body: Buffer.from("<!doctype html><title>ohmail</title>").toString("base64"),
      });
    });
    page.on("request", request => {
      if (request.url().startsWith("http://127.0.0.1:")) referred ||= !!request.headers().referer;
    });
    other!.arm(randomUUID(), 30);
    const attempt = (destination: string, method = "GET") =>
      fetch("http://127.0.0.1:" + destination + "/" + approvalId + "?code=" + browserCode, { method, redirect: "manual" });
    expect((await attempt(other!.destination)).status).toBe(404);
    expect(other!.code === undefined).toBe(true);
    expect((await attempt(proofReturn, "POST")).status).toBe(404);
    expect((await poll()).status).toBe(202);
    await page.goto(arrival);
    await page.addScriptTag({ content: script.outputFiles[0]!.text });
    const send = () => page.evaluate(({ id, destination, code }) => {
      const api = window as unknown as { approval: { handOver(id: string, dest: string, code: string): boolean } };
      api.approval.handOver(id, destination, code);
    }, { id: approvalId, destination: proofReturn, code: browserCode });
    await send();
    await page.waitForURL(url => url.href === arrival + "#returned", { timeout: 5000 });
    expect(referred).toBe(false);
    const inHistory = async () => {
      const { entries } = await cdp.send("Page.getNavigationHistory");
      return entries.some(entry => entry.url.includes("?code="));
    };
    expect(await inHistory()).toBe(false);
    await page.goBack();
    expect(page.url() === arrival).toBe(true);
    await expect.poll(async () => (await poll()).status).toBe(200);
    expect((await (await read()).json()).error.code).toBe("approval_used");
    expect((await call("GET", start)).status).toBe(410);
    expect(await fetch("http://127.0.0.1:" + proofReturn).then(() => false, () => true)).toBe(true);
    // The engine has closed. A failed top-level navigation must lose its Forward entry on Back.
    await page.addScriptTag({ content: script.outputFiles[0]!.text });
    const failed = page.waitForEvent("requestfailed", r => r.url().startsWith("http://127.0.0.1:"));
    await send();
    await failed;
    await expect.poll(inHistory).toBe(true);
    await page.goBack();
    await page.addScriptTag({ content: script.outputFiles[0]!.text });
    await page.evaluate(() => {
      (window as unknown as { approval: { clearFailedReturn(): void } }).approval.clearFailedReturn();
    });
    expect(await inHistory()).toBe(false);
  } finally {
    other?.close();
    await browser.close();
    await engine.stop();
    rmSync(dataDir, { force: true, recursive: true });
  }
}, 60_000);
