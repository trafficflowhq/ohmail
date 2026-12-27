import { randomBytes, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { apiRoutes, createApp } from "@trafficflow/api";
import { devices, sessions } from "@trafficflow/db";
import { hashToken, totpNow } from "@trafficflow/services";
import { calendarFeed } from "@trafficflow/services/calendar";
import { FIXED_NOW, makeDeps, req, seedSession, seedSessionFor } from "./helpers.js";

const app = createApp(apiRoutes);
const approval = "/auth/desktop-approval";
const desktop = "desktop-linux";
const loopback = () => "45678/" + randomBytes(16).toString("hex");

async function rig(calendar = false) {
  const { db, deps: base, clock } = await makeDeps();
  const deps = calendar ? { ...base, services: { ...base.services!, calendar: calendarFeed } } : base;
  const me = await seedSession(db, { now: FIXED_NOW, lastTwofaAt: FIXED_NOW });
  const call = (path: string, data?: object, bearer?: string, ip = "203.0.113.10") =>
    app.handle(req(data ? "POST" : "GET", path, {
      headers: { "x-forwarded-for": ip }, bearer, ...(data ? { body: JSON.stringify(data) } : {}),
    }), { ...deps, hello: { ...deps.hello!, flavor: "managed" }, session: null, idempotency: null });
  const start = async (proofReturn: string, kind = desktop, extra?: { label: string; scope?: string }) => {
    const verifier = randomBytes(32).toString("base64url");
    const issued = await call(approval, { challenge: hashToken(verifier), kind, approvalCodes: true, proofReturn, ...extra });
    const { approvalId, deviceCode, returnsProof } = await issued.json();
    const path = approval + "/" + approvalId;
    const read = (bearer = me.token, recover = false) => call(path + (recover ? "?recover=1" : ""), undefined, bearer);
    const confirm = (bearer = me.token) => call(path + "/confirm", {}, bearer, "198.51.100.3");
    const deny = (bearer = me.token) => call(path + "/deny", {}, bearer);
    const claim = (browserCode?: string, secret = verifier) =>
      call(approval + "/claim", { approvalId, verifier: secret, kind, browserCode });
    return { path, issued, deviceCode, returnsProof, read, confirm, claim, deny };
  };
  return { db, clock, call, start, me };
}

describe("returning a browser approval to the asking app", () => {
  it.each(["mobile-ios", "mobile-android", "macos", desktop, "desktop-macos", "desktop-windows"])(
    "the approval name follows the granted access for %s, regardless of the label", async kind => {
      const { start, call, me } = await rig(true);
      const phone = kind.startsWith("mobile-");
      for (const label of ["ohcal · Mila", "Mila"]) {
        for (const calendar of [false, true]) {
          const destination = phone ? (calendar ? "ohmail" : "ohcal") : "manual";
          const request = await start(destination, kind, calendar ? { label, scope: "calendar" } : { label });
          if (calendar && !phone) {
            expect(request.issued.status).toBe(400);
            continue;
          }
          expect(request.issued.status).toBe(200);
          const first = await (await request.read()).json();
          const { browserCode } = await (await request.confirm()).json();
          const reload = await (await request.read(me.token, true)).json();
          const grant = await (await request.claim(browserCode)).json();
          const access = await call("/mailboxes", undefined, grant.tokens.accessToken);
          expect(access.status).toBe(calendar ? 403 : 200);
          for (const read of [first, reload]) {
            expect(read.scope).toBe(calendar ? "calendar" : undefined);
            expect(read.scope === "calendar" ? "ohcal" : "ohmail").toBe(access.status === 403 ? "ohcal" : "ohmail");
          }
        }
      }
    },
  );

  it.each([[desktop, loopback()], ["mobile-ios", "ohmail"], ["mobile-android", "ohcal-preview"], [desktop, "manual"]])(
    "a forwarded %s request needs both proofs even after a fresh factor", async (kind, destination) => {
      const { start, db, me } = await rig();
      const request = await start(destination!, kind);
      const first = await request.confirm();
      expect(first.status).toBe(200);
      const { browserCode } = await first.json();
      expect((await request.claim()).status).toBe(202);
      expect(typeof browserCode === "string" && /^\d{6}$/.test(browserCode)).toBe(true);
      const wrong = String((Number(browserCode) + 1) % 1000000).padStart(6, "0");
      expect((await request.claim(wrong)).status).toBe(202);
      expect((await request.claim(browserCode, randomUUID())).status).toBe(400);
      expect(await db.select({ id: devices.id }).from(devices)).toHaveLength(0);
      expect(await db.select({ id: sessions.id }).from(sessions)).toHaveLength(1);
      expect(request.returnsProof).toBe(true);
      expect(request.deviceCode === undefined).toBe(true);
      expect((await (await request.confirm()).json()).browserCode === undefined).toBe(true);
      const other = await seedSessionFor(db, { userId: me.userId, accountId: me.accountId, now: FIXED_NOW, lastTwofaAt: FIXED_NOW });
      expect((await (await request.read(other.token, true)).json()).browserCode === undefined).toBe(true);
      expect((await (await request.read(me.token, true)).json()).browserCode === browserCode).toBe(true);
      expect((await request.claim(browserCode)).status).toBe(200);
      expect((await request.claim(browserCode)).status).toBe(410);
    },
  );

  it("one verification opens the server window and the press consumes no further factor", async () => {
    const { start, clock, me, call } = await rig();
    const { secret } = await (await call("/auth/2fa/totp/enroll", {}, me.token)).json();
    const check = (path: string) => call("/auth/" + path, { code: totpNow(secret, clock.now()) }, me.token);
    expect((await check("2fa/totp/activate")).status).toBe(200);
    clock.advance(301_000);
    const proofReturn = loopback();
    const request = await start(proofReturn);
    const stale = await (await request.read()).json();
    expect(stale.stepUpRequired && stale.proofReturn === proofReturn).toBe(true);
    expect((await request.confirm()).status).toBe(403);
    expect((await check("step-up/totp")).status).toBe(200);
    const read = await (await request.read()).json();
    expect(read.stepUpRequired).toBe(false);
    expect(read.totpProof === undefined && read.codeRequired === undefined).toBe(true);
    const { browserCode } = await (await request.confirm()).json();
    expect((await request.claim(browserCode)).status).toBe(200);
  });

  it.each(["before", "after"])("Not me wins %s confirmation until the app claims", async order => {
    const { start, db } = await rig();
    const request = await start("manual");
    const proof = order === "after" ? (await (await request.confirm()).json()).browserCode : undefined;
    if (order === "after") expect(typeof proof === "string").toBe(true);
    expect((await request.deny()).status).toBe(200);
    for (const response of [await request.confirm(), await request.claim(proof)]) {
      expect(response.status).toBe(410);
      expect((await response.json()).error.code).toBe("approval_denied");
    }
    expect(await db.select({ id: devices.id }).from(devices)).toHaveLength(0);
    expect(await db.select({ id: sessions.id }).from(sessions)).toHaveLength(1);
  });

  it("reports confirmation elsewhere without offering recovery to another session", async () => {
    const { start, db, me } = await rig();
    const second = await seedSessionFor(db, { userId: me.userId, accountId: me.accountId, now: FIXED_NOW, lastTwofaAt: FIXED_NOW });
    const request = await start("manual");
    const { browserCode } = await (await request.confirm()).json();
    const elsewhere = await (await request.read(second.token, true)).json();
    expect(elsewhere.confirmedElsewhere).toBe(true);
    expect(elsewhere.browserCode === undefined && elsewhere.browserCodePending === undefined).toBe(true);
    const here = await (await request.read(me.token, true)).json();
    expect(here.confirmedElsewhere === undefined && here.browserCode === browserCode).toBe(true);
    expect((await request.claim(browserCode)).status).toBe(200);
    expect((await (await request.read(second.token)).json()).error.code).toBe("approval_used");
  });

  it("reports an unverifiable browser network before confirmation and rejects the press by name", async () => {
    const { start, call, me } = await rig();
    const request = await start(loopback());
    const read = await call(request.path, undefined, me.token, "");
    expect((await read.json()).network).toBe("unknown");
    const press = await call(request.path + "/confirm", {}, me.token, "");
    expect(press.status).toBe(403);
    expect((await press.json()).error.code).toBe("approval_network");
    expect((await request.claim()).status).toBe(202);
  });

  it("keeps another account out and honours Not me, expiry and five guesses", async () => {
    const { db, clock, start } = await rig();
    const other = await seedSession(db, { now: FIXED_NOW, lastTwofaAt: FIXED_NOW });
    const request = await start(loopback());
    const { browserCode } = await (await request.confirm()).json();
    expect((await request.read(other.token, true)).status).toBe(404);
    expect((await request.confirm(other.token)).status).toBe(404);
    expect((await request.deny(other.token)).status).toBe(404);
    expect((await request.deny()).status).toBe(200);
    expect((await request.claim(browserCode)).status).toBe(410);
    const guesses = await start(loopback());
    const correct = (await (await guesses.confirm()).json()).browserCode;
    for (let i = 0; i < 5; i++) expect((await guesses.claim("wrong")).status).toBe(i === 4 ? 410 : 202);
    expect((await guesses.claim(correct)).status).toBe(410);
    const late = await start(loopback());
    const proof = (await (await late.confirm()).json()).browserCode;
    clock.advance(300_000);
    expect((await late.claim(proof)).status).toBe(410);
    expect(await db.select({ id: devices.id }).from(devices)).toHaveLength(0);
  });

  it("accepts no supplied URL, guessed scheme, privileged port or extra path", async () => {
    const { start } = await rig();
    for (const dest of ["https://mail.example", "ohmail", "80/" + "a".repeat(32), "65536/" + "b".repeat(32), loopback() + "/extra"]) {
      expect((await start(dest)).issued.status).toBe(400);
    }
    expect((await start(loopback(), "mobile-ios")).issued.status).toBe(400);
  });
});
