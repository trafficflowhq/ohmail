import { randomBytes, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { apiRoutes, createApp } from "@trafficflow/api";
import { FIXED_NOW, makeDeps, req, seedSession } from "../packages/api/test/helpers.js";
import { newDesktopLinkPair, pollDesktopApproval, requestDesktopApproval } from "../apps/sidecar/src/cloud-signin.js";
import { awaitBrowserApproval, type BrowserApprovalDeps } from "../apps/mobile/src/net/approval.js";

const path = "/auth/desktop-approval";
const baseUrl = "https://post.example";
const pending = { status: "pending", retryAfterMs: 2000 };
const app = createApp(apiRoutes);
const pair = () => ({ accessToken: randomUUID(), refreshToken: randomUUID(), tokenType: "Bearer", expiresIn: 900 });

// Recorded fields, with fresh identifiers and proofs. Releases 2.2.0, 2.2.20 and 2.2.33
// sent the same two shapes, depending on whether the browser had to return a code.
async function hosted() {
  const { deps, db, clock } = await makeDeps();
  const me = await seedSession(db, { now: FIXED_NOW, lastTwofaAt: FIXED_NOW });
  const post = (url: string, body: object, bearer?: string, ip = "203.0.113.8") =>
    app.handle(req("POST", url, { body: JSON.stringify(body), bearer, headers: { "x-forwarded-for": ip } }),
      { ...deps, hello: { ...deps.hello!, flavor: "managed" }, session: null, idempotency: null });
  return { post, me, clock, config: deps.authConfig };
}

describe("installed clients on a managed server", () => {
  it.each(["desktop-linux", "mobile-ios", "mobile-android"])("keeps both released approval formats on %s", async kind => {
    const { post, me } = await hosted();
    for (const mode of ["2.1.24", "device", "return"]) {
      const { challenge, verifier } = newDesktopLinkPair();
      const label = "Desk";
      const start = await post(path, mode === "2.1.24" ? { challenge, kind, label } : { challenge, kind, label, approvalCodes: true });
      expect(start.status).toBe(200);
      const { approvalId, deviceCode, expiresIn, returnsProof } = await start.json();
      expect(returnsProof).toBeUndefined();
      expect(expiresIn).toBe(300);
      expect(mode === "2.1.24" ? deviceCode === undefined : /^\d{6}$/.test(deviceCode)).toBe(true);
      const claim = (browserCode?: string) => post(path + "/claim", { approvalId, verifier, kind, browserCode });
      const first = await claim();
      expect(first.status).toBe(202);
      expect(await first.json()).toEqual(pending);
      const reverse = mode === "return";
      const data = reverse ? { requestBrowserCode: true, bindingCode: deviceCode } : { deviceCode };
      const confirmation = await post(path + "/" + approvalId + "/confirm", data, me.token, reverse ? "198.51.100.7" : undefined);
      expect(confirmation.status).toBe(200);
      const { browserCode } = await confirmation.json();
      if (reverse) {
        const prompt = await claim();
        expect(prompt.status).toBe(202);
        expect(await prompt.json()).toEqual({ ...pending, browserCodeRequired: true });
      }
      const done = await claim(browserCode);
      expect(done.status).toBe(200);
      const { tokens } = await done.json();
      expect(!!tokens.accessToken && !!tokens.refreshToken).toBe(true);
      expect((await claim(browserCode)).status).toBe(410);
    }
  });
});

function phone(fetchImpl: BrowserApprovalDeps["fetchImpl"], selfHosted = false) {
  const displayed: string[] = [];
  let launch: string | undefined;
  const run = () => awaitBrowserApproval({
    kind: "mobile-ios", label: "Phone", proofReturn: "ohmail", previousSession: null,
    pkce: async () => newDesktopLinkPair(), fetchImpl, now: Date.now,
    showCode: async code => { displayed.push(code); },
    enterCode: async () => "7".repeat(6),
    open: async (_url, _signal, exit, proof) => { launch = proof; exit("cancelled"); return true; },
    sleep: async () => { throw Error("Unexpected wait"); }, close() {},
  }, { origin: baseUrl, selfHosted }, new AbortController().signal);
  return { run, displayed, launch: () => launch };
}

describe("current clients reading released server answers", () => {
  it.each(["2.1.24", "device", "return", "self-hosted"])("chooses the %s protocol without a version check", async mode => {
    const deviceCode = "4".repeat(6);
    const launch = Date.now() + "." + randomBytes(16).toString("hex");
    const start = { approvalId: randomUUID(), expiresIn: 300,
      ...(mode === "2.1.24" ? {} : mode === "self-hosted" ? { bindingCode: deviceCode, launch } : { deviceCode }) };
    const reverse = mode === "return" || mode === "self-hosted";
    const wire = (body: string) => {
      const data = JSON.parse(body);
      if (data.challenge) return Response.json(start);
      if (reverse && !data.browserCode) return Response.json({ ...pending, browserCodeRequired: true }, { status: 202 });
      if (reverse && data.browserCode !== "7".repeat(6)) throw Error("Missing return code");
      return Response.json({ tokens: pair() });
    };
    if (mode !== "self-hosted") {
      const { verifier, challenge } = newDesktopLinkPair();
      const opts = { baseUrl, verifier, label: "Desk", proofReturn: "manual",
        fetchImpl: async (_url: unknown, init?: RequestInit) => wire(String(init?.body)) };
      const opened = await requestDesktopApproval(opts, challenge);
      expect(opened.returnsProof).toBeUndefined();
      expect(opened.deviceCode === (mode === "2.1.24" ? undefined : deviceCode)).toBe(true);
      const next = await pollDesktopApproval(opts, opened.approvalId);
      if (reverse) {
        expect(next).toEqual({ ...pending, browserCodeRequired: true });
        expect((await pollDesktopApproval(opts, opened.approvalId, "7".repeat(6))).status).toBe("approved");
      } else expect(next.status).toBe("approved");
    }
    const sheet = phone(async (_url, init) => {
      const request = init as RequestInit;
      return request.method === "GET" ? new Response("") : wire(String(request.body));
    }, mode === "self-hosted");
    expect((await sheet.run()).ok).toBe(true);
    expect(sheet.displayed.length).toBe(mode === "2.1.24" ? 0 : 1);
    expect(sheet.launch() === (mode === "self-hosted" ? launch : undefined)).toBe(true);
  });

  it("names the wait on desktop and phone and admits the address again after the window", async () => {
    const { post, config, clock } = await hosted();
    const start = () => post(path, { challenge: newDesktopLinkPair().challenge, approvalCodes: true, proofReturn: "manual" });
    for (let n = 0; n < config.maxDesktopApprovalsPerWindow; n++) expect((await start()).status).toBe(200);
    const fetchImpl = async (_url: unknown, init?: RequestInit) => post(path, JSON.parse(String(init?.body)));
    await expect(requestDesktopApproval({ baseUrl, label: "Desk", fetchImpl }, newDesktopLinkPair().challenge))
      .rejects.toMatchObject({ status: 429, code: "rate_limited", message: expect.stringMatching(/minutes.*try again/i) });
    const result = await phone((url, init) => fetchImpl(url, init as RequestInit)).run();
    expect(!result.ok && result.reason.say === "signInRateLimited").toBe(true);
    clock.advance(config.failureWindowMs + 1);
    expect((await start()).status).toBe(200);
  });
});
