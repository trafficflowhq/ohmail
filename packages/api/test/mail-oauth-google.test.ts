import { beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, apiRoutes, type ApiDeps } from "@trafficflow/api";
import { calConnections, mailboxes, mailboxCredentials, type Db } from "@trafficflow/db";
import { mailboxOauthCeremonies } from "@trafficflow/db/cloud";
import { revokeGoogleToken, type FetchLike } from "@trafficflow/core";
import { and, eq } from "drizzle-orm";
import { makeDeps, seedSession, req, FIXED_NOW } from "./helpers.js";

/**
 * GMAIL BY "SIGN IN WITH GOOGLE" on the managed host: start, the bounce, complete, and the removal that
 * ends the grant, each against a stubbed Google token and revoke endpoint. The guards are the Microsoft
 * door's, asserted again for this door: the session's account is the ceremony's before Google is asked,
 * the address is Google's verified claim, the token is sealed, and a ceremony is spent once.
 */

const app = createApp(apiRoutes);
const REDIRECT = "https://api.ohmail.app/mail/oauth/google/callback";
const ADDRESS = "mila@lichtgrat.example";
const b64u = (s: string): string => Buffer.from(s, "utf8").toString("base64url");
const idToken = (claims: Record<string, unknown>): string => `x.${b64u(JSON.stringify(claims))}.x`;

interface Seen { url: string; form: URLSearchParams }

function googleEndpoint(grant: Record<string, unknown> = {}) {
  const seen: Seen[] = [];
  const fetch: FetchLike = async (url, init) => {
    const form = new URLSearchParams(init.body);
    seen.push({ url, form });
    const body = url === "https://oauth2.googleapis.com/revoke" ? {} : {
      access_token: "ya29.ACCESS-1", refresh_token: "1//REFRESH-1", expires_in: 3599, token_type: "Bearer",
      scope: "https://mail.google.com/ openid https://www.googleapis.com/auth/userinfo.email",
      id_token: idToken({ email: ADDRESS, email_verified: true, sub: "1234" }),
      ...grant,
    };
    return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
  };
  return { fetch, seen };
}

interface World {
  db: Db;
  deps: ApiDeps;
  token: string;
  accountId: string;
  google: ReturnType<typeof googleEndpoint>;
  H: (r: Request, over?: Partial<ApiDeps>) => Promise<Response>;
}

async function world(o: { onboarding?: boolean; armed?: boolean; grant?: Record<string, unknown> } = {}): Promise<World> {
  const { db, deps } = await makeDeps();
  const s = await seedSession(db, { now: FIXED_NOW, lastTwofaAt: FIXED_NOW });
  const google = googleEndpoint(o.grant);
  const base: ApiDeps = {
    ...deps,
    appOrigin: "https://ohmail.app",
    oauthFetch: google.fetch,
    ...(o.armed === false ? {} : {
      googleMail: { clientId: "client-1.apps.example", clientSecret: "secret-1", redirectUri: REDIRECT, onboarding: o.onboarding ?? true },
      revokeGoogleGrant: async (token: string) => { await revokeGoogleToken({ token, fetch: google.fetch }); },
    }),
  };
  return {
    db, deps: base, token: s.token, accountId: s.accountId, google,
    H: (r, over) => app.handle(r, { ...base, ...over, session: null, idempotency: null }),
  };
}

const json = async <T>(res: Response): Promise<T> => {
  const body = (await res.json()) as { data?: T } & T;
  return (body.data ?? body) as T;
};

async function start(w: World, body: unknown = {}): Promise<{ state: string; authorizeUrl: string }> {
  const res = await w.H(req("POST", "/mail/oauth/google/start", { bearer: w.token, body: JSON.stringify(body) }));
  expect(res.status, await res.clone().text()).toBe(201);
  return json(res);
}

const complete = (w: World, token: string, state: string, code = "4/0AUTH-CODE"): Promise<Response> =>
  w.H(req("POST", "/mail/oauth/google/complete", { bearer: token, body: JSON.stringify({ state, code }) }));

const errorOf = async (res: Response): Promise<{ code: string; details?: { reason?: string } }> =>
  ((await res.json()) as { error: { code: string; details?: { reason?: string } } }).error;

beforeEach(() => { vi.restoreAllMocks(); });

describe("the Google door is offered only where the managed host arms it", () => {
  it("availability says yes with the switch on, no with it off or without a client", async () => {
    for (const [o, want] of [[{}, true], [{ onboarding: false }, false], [{ armed: false }, false]] as const) {
      const w = await world(o);
      const res = await w.H(req("GET", "/mail/oauth/google/availability", { bearer: w.token }));
      expect(res.status).toBe(200);
      expect((await json<{ available: boolean }>(res)).available).toBe(want);
    }
  });

  it("a start where it is off is a 503 that names the gap, and mints nothing", async () => {
    const w = await world({ onboarding: false });
    const res = await w.H(req("POST", "/mail/oauth/google/start", { bearer: w.token, body: "{}" }));
    expect(res.status).toBe(503);
    expect((await errorOf(res)).code).toBe("oauth_unconfigured");
    expect(await w.db.select().from(mailboxOauthCeremonies)).toHaveLength(0);
  });
});

describe("POST /mail/oauth/google/start", () => {
  it("binds a sealed PKCE ceremony to the session's account and sends the person to Google with the exact redirect", async () => {
    const w = await world();
    const { state, authorizeUrl } = await start(w);
    const [row] = await w.db.select().from(mailboxOauthCeremonies).where(eq(mailboxOauthCeremonies.state, state));
    expect(row).toMatchObject({ accountId: w.accountId, provider: "google", purpose: "mailbox" });
    const verifier = await w.deps.keyProvider.decrypt(row!.codeVerifierEnc, row!.codeVerifierKeyVersion);
    expect(row!.codeVerifierEnc).not.toContain(verifier);
    const u = new URL(authorizeUrl);
    expect(u.origin).toBe("https://accounts.google.com");
    expect(u.searchParams.get("redirect_uri")).toBe(REDIRECT);
    expect(u.searchParams.get("scope")).toBe("openid email https://mail.google.com/");
    expect(u.searchParams.get("state")).toBe(state);
    expect(u.searchParams.get("code_challenge_method")).toBe(`S${256}`);
    expect(u.searchParams.get("client_id")).toBe("client-1.apps.example");
  });
});

describe("GET /mail/oauth/google/callback", () => {
  const bounce = async (w: World, query: string): Promise<URL> => {
    const res = await w.H(req("GET", `/mail/oauth/google/callback?${query}`));
    expect(res.status).toBe(303);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    return new URL(res.headers.get("location")!);
  };

  it("bounces to the app's own origin with the single-use values and names Google", async () => {
    const w = await world();
    const state = "s".repeat(43);
    const to = await bounce(w, `state=${state}&code=4/0AUTH&scope=x`);
    expect(to.origin).toBe("https://ohmail.app");
    expect(Object.fromEntries(to.searchParams)).toEqual({ settings: "mailboxes", oauth: "pending", state, code: "4/0AUTH", provider: "google" });
  });

  it("a Workspace block comes back as the administrator's, a cancel as the person's own", async () => {
    const w = await world();
    expect((await bounce(w, "error=admin_policy_enforced")).searchParams.get("reason")).toBe("admin_consent_required");
    expect((await bounce(w, "error=access_denied")).searchParams.get("reason")).toBe("consent_declined");
    expect((await bounce(w, "state=short&code=x")).searchParams.get("reason")).toBe("state_invalid");
  });
});

describe("POST /mail/oauth/google/complete", () => {
  it("stores a Gmail mailbox at Google's servers with the refresh token sealed, its address Google's verified one", async () => {
    const w = await world();
    const { state } = await start(w);
    const res = await complete(w, w.token, state);
    expect(res.status, await res.clone().text()).toBe(201);
    const [mb] = await w.db.select().from(mailboxes).where(eq(mailboxes.accountId, w.accountId));
    expect(mb).toMatchObject({ address: ADDRESS, provider: "gmail", authKind: "oauth", status: "connected" });
    const [cred] = await w.db.select().from(mailboxCredentials).where(eq(mailboxCredentials.mailboxId, mb!.id));
    expect(cred!.transport).toBe("imap");
    expect(cred!.meta).toMatchObject({
      host: "imap.gmail.com", port: 993, secure: true, user: ADDRESS, authType: "oauth2", provider: "google",
      smtp: { host: "smtp.gmail.com", port: 465, secure: true },
    });
    expect(cred!.secretEnc).not.toContain("REFRESH-1");
    expect(await w.deps.keyProvider.decrypt(cred!.secretEnc, cred!.keyVersion)).toBe("1//REFRESH-1");
    // The exchange: confidential client + the ceremony's own verifier + the exact redirect.
    const form = w.google.seen[0]!.form;
    expect(w.google.seen[0]!.url).toBe("https://oauth2.googleapis.com/token");
    expect(form.get("grant_type")).toBe("authorization_code");
    expect(form.get("redirect_uri")).toBe(REDIRECT);
    expect(form.get("client_secret")).toBe("secret-1");
    expect(form.get("code_verifier")).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("a second consent for the same address reconnects the same mailbox", async () => {
    const w = await world();
    await complete(w, w.token, (await start(w)).state);
    const again = await complete(w, w.token, (await start(w)).state);
    expect(again.status).toBe(200);
    expect(await w.db.select().from(mailboxes).where(eq(mailboxes.accountId, w.accountId))).toHaveLength(1);
  });

  it("another account cannot finish this ceremony, and Google is never asked", async () => {
    const w = await world();
    const { state } = await start(w);
    const other = await seedSession(w.db, { now: FIXED_NOW });
    const res = await complete(w, other.token, state);
    expect(res.status).toBe(403);
    expect((await errorOf(res)).details?.reason).toBe("account_mismatch");
    expect(w.google.seen).toHaveLength(0);
    expect(await w.db.select().from(mailboxes)).toHaveLength(0);
  });

  it("a spent state is refused the second time", async () => {
    const w = await world();
    const { state } = await start(w);
    await complete(w, w.token, state);
    const res = await complete(w, w.token, state);
    expect(res.status).toBe(400);
    expect((await errorOf(res)).code).toBe("oauth_state_invalid");
    expect(w.google.seen).toHaveLength(1);
  });

  it("the account that spent a state is told it was already used; anybody else, and an unknown state, that the link is not valid", async () => {
    const w = await world();
    const { state } = await start(w);
    expect((await complete(w, w.token, state)).status).toBe(201);
    // The same account again: a reloaded page, a restored tab. One sentence, calm, and Google is not asked.
    const again = await complete(w, w.token, state);
    expect(again.status).toBe(400);
    const own = ((await again.json()) as { error: { code: string; message: string; details?: { reason?: string } } }).error;
    expect(own).toMatchObject({ code: "oauth_state_invalid", details: { reason: "state_spent" } });
    expect(own.message).toBe("That Google sign-in was already used. If the mailbox is in your list, it is connected. If it is not, start again from Settings.");
    // Another account presenting it learns nothing: a spent state and one that never was are one answer.
    const other = await seedSession(w.db, { now: FIXED_NOW });
    const theirs = await errorOf(await complete(w, other.token, state));
    const never = await errorOf(await complete(w, other.token, "n".repeat(43)));
    expect(theirs).toMatchObject({ code: "oauth_state_invalid", details: { reason: "state_invalid" } });
    expect(never).toEqual(theirs);
    // The same account with a state that never was: the invalid link, not "already used".
    expect((await errorOf(await complete(w, w.token, "u".repeat(43)))).details?.reason).toBe("state_invalid");
    expect(w.google.seen, "a refused state reached Google").toHaveLength(1);
    expect(await w.db.select().from(mailboxes).where(eq(mailboxes.accountId, w.accountId))).toHaveLength(1);
  });

  it("an unticked Gmail permission, a missing refresh token or an unverified address stores nothing", async () => {
    for (const grant of [
      { scope: "openid https://www.googleapis.com/auth/userinfo.email" },
      { refresh_token: undefined },
      { id_token: idToken({ email: ADDRESS, email_verified: false }) },
    ]) {
      const w = await world({ grant });
      const res = await complete(w, w.token, (await start(w)).state);
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(await w.db.select().from(mailboxes)).toHaveLength(0);
      expect(await w.db.select().from(mailboxCredentials)).toHaveLength(0);
    }
  });

  it("a Microsoft ceremony's state is no Google sign-in", async () => {
    const w = await world();
    const { state } = await start(w);
    await w.db.update(mailboxOauthCeremonies).set({ provider: "microsoft" }).where(eq(mailboxOauthCeremonies.state, state));
    const res = await complete(w, w.token, state);
    expect((await errorOf(res)).code).toBe("oauth_state_invalid");
    expect(w.google.seen).toHaveLength(0);
  });
});

describe("removing a Gmail mailbox signed in with Google", () => {
  async function connected(w: World): Promise<string> {
    await complete(w, w.token, (await start(w)).state);
    const [mb] = await w.db.select().from(mailboxes).where(eq(mailboxes.accountId, w.accountId));
    return mb!.id;
  }
  const revokes = (w: World): string[] =>
    w.google.seen.filter((s) => s.url === "https://oauth2.googleapis.com/revoke").map((s) => s.form.get("token") ?? "");

  it("ends the grant at Google after the removal, with the stored refresh token", async () => {
    const w = await world();
    const id = await connected(w);
    const res = await w.H(req("DELETE", `/mailboxes/${id}`, { bearer: w.token }));
    expect(res.status).toBe(204);
    expect(revokes(w)).toEqual(["1//REFRESH-1"]);
    expect(await w.db.select().from(mailboxCredentials).where(eq(mailboxCredentials.mailboxId, id))).toHaveLength(0);
  });

  it("keeps the grant where this account's Google calendar may ride it", async () => {
    const w = await world();
    const id = await connected(w);
    await w.db.insert(calConnections).values({ accountId: w.accountId, provider: "google", organizerAddresses: [ADDRESS.toUpperCase()] });
    const res = await w.H(req("DELETE", `/mailboxes/${id}`, { bearer: w.token }));
    expect(res.status).toBe(204);
    expect(revokes(w)).toEqual([]);
  });

  it("a revoke Google refuses never undoes the removal", async () => {
    const w = await world();
    const id = await connected(w);
    const res = await w.H(req("DELETE", `/mailboxes/${id}`, { bearer: w.token }), {
      revokeGoogleGrant: async () => { throw new Error("google is down"); },
    });
    expect(res.status).toBe(204);
    const [mb] = await w.db.select().from(mailboxes).where(and(eq(mailboxes.id, id)));
    expect(mb!.status).toBe("disabled");
  });
});
