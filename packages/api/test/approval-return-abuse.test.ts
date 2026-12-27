import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { apiRoutes, createApp } from "@trafficflow/api";
import { devices, sessions } from "@trafficflow/db";
import { hashToken } from "@trafficflow/services";
import { FIXED_NOW, makeDeps, req, seedSession } from "./helpers.js";

/** Somebody who asked for a request on their own computer and sent its link holds the verifier, and nothing else. */
const app = createApp(apiRoutes);
const approval = "/auth/desktop-approval";
const loopback = () => "45678/" + randomBytes(16).toString("hex");

async function rig(flavor: "managed" | "selfhost" = "managed") {
  const { db, deps } = await makeDeps();
  const me = await seedSession(db, { now: FIXED_NOW, lastTwofaAt: FIXED_NOW });
  const call = (path: string, data?: object, bearer?: string, ip = "203.0.113.10") =>
    app.handle(req(data ? "POST" : "GET", path, {
      headers: { "x-forwarded-for": ip }, bearer, ...(data ? { body: JSON.stringify(data) } : {}),
    }), { ...deps, hello: { ...deps.hello!, flavor }, session: null, idempotency: null });
  const ask = async (over: object = {}) => {
    const verifier = randomBytes(32).toString("base64url");
    const issued = await call(approval, {
      challenge: hashToken(verifier), kind: "desktop-macos", approvalCodes: true, proofReturn: loopback(), ...over,
    });
    const { approvalId } = await issued.clone().json() as { approvalId: string };
    const claim = (browserCode?: unknown) =>
      call(approval + "/claim", { approvalId, verifier, kind: "desktop-macos", browserCode }, undefined, "198.51.100.77");
    return { issued, approvalId, claim, press: (body: object) => call(`${approval}/${approvalId}/confirm`, body, me.token) };
  };
  const taken = async () => (await db.select({ id: devices.id }).from(devices)).length
    + (await db.select({ id: sessions.id }).from(sessions)).length - 1;
  return { ask, call, me, taken };
}

describe("a link somebody else sent", () => {
  it.each([
    ["the code their app shows", { deviceCode: "123456" }],
    ["a code asked for the other way round", { requestBrowserCode: true, bindingCode: "123456" }],
    ["a request for the browser's code", { requestBrowserCode: true }],
    ["a binding code", { bindingCode: "123456" }],
    ["an authenticator code of its own", { totpCode: "123456", totpProof: "a".repeat(32) }],
    ["an authenticator proof alone", { totpProof: "a".repeat(32) }],
  ])("a press that carries %s confirms nothing", async (_what, body) => {
    const { ask, taken } = await rig();
    const request = await ask();
    expect((await request.press(body)).status).toBe(404);
    expect((await request.claim()).status).toBe(202);
    expect(await taken()).toBe(0);
  });

  it("a press that names its own lesser terms still issues a proof", async () => {
    const { ask, taken } = await rig();
    const request = await ask();
    const pressed = await request.press({ proofReturn: null, legacyApproval: true, approvalCodes: false });
    expect((await pressed.json()).browserCode).toMatch(/^\d{6}$/);
    expect(await (await request.claim()).json()).toMatchObject({ browserCodeRequired: true });
    expect(await taken()).toBe(0);
  });

  it.each([[null], [""], [0], [true], [[]], [["ohmail"]], [{ code: 1 }], ["000000"], ["１２３４５６"], [" 12345"], ["1234567"]])(
    "a claim with %j for the proof gets no session", async (proof) => {
      const { ask, taken } = await rig();
      const request = await ask();
      const { browserCode } = await (await request.press({})).json();
      if (browserCode === proof) return;
      const answer = await request.claim(proof);
      expect(answer.status).toBe(202);
      expect(await answer.json()).not.toHaveProperty("tokens");
      expect(await taken()).toBe(0);
    },
  );

  it("claims that race the press get no session, and one proof is spent once", async () => {
    const { ask, taken } = await rig();
    const request = await ask();
    const race = await Promise.all([request.claim(), request.press({}), request.claim(), request.claim(), request.claim()]);
    const { browserCode } = await race[1]!.json();
    for (const answer of [race[0]!, race[2]!, race[3]!, race[4]!]) expect(answer.status).toBe(202);
    expect(await taken()).toBe(0);
    const spent = await Promise.all([1, 2, 3].map(() => request.claim(browserCode)));
    expect(spent.map((answer) => answer.status).sort()).toEqual([200, 410, 410]);
  });
});

describe("a request in terms the server does not offer", () => {
  it.each([
    ["a proof without the code support behind it", { approvalCodes: undefined }],
    ["nothing", { proofReturn: null }],
    ["an empty destination", { proofReturn: "" }],
    ["a list", { proofReturn: ["ohmail"] }],
    ["another host", { proofReturn: "45678@mail.example/" + "a".repeat(32) }],
    ["a line break", { proofReturn: loopback() + "\n" }],
    ["capital letters", { proofReturn: "45678/" + "A".repeat(32) }],
    ["a script", { proofReturn: "javascript:alert(1)" }],
    ["a phone's scheme on a computer", { proofReturn: "ohcal" }],
    ["a scheme with an address", { proofReturn: "ohmail://mail.example", kind: "mobile-ios" }],
  ])("refuses %s", async (_what, over) => {
    const { ask } = await rig();
    expect((await ask(over)).issued.status).toBe(400);
  });

  it("offers no automatic return on a server of one's own", async () => {
    const { ask } = await rig("selfhost");
    expect((await ask({ kind: "mobile-ios", proofReturn: "ohmail" })).issued.status).toBe(400);
  });
});
