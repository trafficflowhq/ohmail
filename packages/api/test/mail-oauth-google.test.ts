import { beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, apiRoutes, type ApiDeps } from "@trafficflow/api";
import { calConnections, mailboxes, mailboxCredentials, sessions, type AccessVerdict, type Db, type EntitlementsPort } from "@trafficflow/db";
import { authEvents, mailboxOauthCeremonies } from "@trafficflow/db/cloud";
import { revokeGoogleToken, type FetchLike } from "@trafficflow/core";
import { decryptMailboxCredential } from "@trafficflow/core/mail";
import { throttleKeysFor } from "@trafficflow/services";
import { and, eq } from "drizzle-orm";
import { makeDeps, seedSession, seedSessionFor, req, FIXED_NOW } from "./helpers.js";

/**
 * GMAIL BY "SIGN IN WITH GOOGLE" on the managed host: start, the bounce, complete, and the removal that
 * ends the grant, each against a stubbed Google token and revoke endpoint. The guards are the Microsoft
 * door's, asserted again for this door: the session's account is the ceremony's before Google is asked,
 * the address is Google's verified claim, the token is sealed, and a ceremony is spent once.
 */

const app = createApp(apiRoutes);
const REDIRECT = "https://api.ohmail.app/mail/oauth/google/callback";
const ADDRESS = "mila@lichtgrat.example";
const OTHER_ADDRESS = "other@lichtgrat.example";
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

/** An entitlements program that answers every account with this verdict. */
function programSaying(verdict: AccessVerdict): EntitlementsPort {
  const access = async () => verdict;
  return {
    access, accessOrFault: access,
    spend: async (_a, _b, attempt) => ({ verdict: "ok", charged: true, attempt }),
    release: async () => "settled", manageLink: async () => null, releaseAccount: async () => "none",
  };
}
const lifecycle = (state: "trialing" | "active" | "grace" | "past_due", formerlyPaid: boolean) => ({
  state, closedReason: null, trialEndsAt: state === "trialing" ? "2026-12-14T12:00:00.000Z" : null, graceUntil: null,
  closedAt: null, erasureAt: null, erasedAt: null, formerlyPaid,
});
const LIMITS = { mailboxes: 100, storageBytes: null, canAddMailbox: true, aiEnabled: true };
const TRIAL: AccessVerdict = { ok: true, limits: LIMITS, lifecycle: lifecycle("trialing", false) };
const PAID: AccessVerdict = { ok: true, limits: LIMITS, lifecycle: lifecycle("active", true) };

async function world(o: {
  onboarding?: boolean; armed?: boolean; grant?: Record<string, unknown>; verdict?: AccessVerdict; seatCap?: number;
} = {}): Promise<World> {
  const { db, deps } = await makeDeps();
  if (o.verdict) deps.services = { ...deps.services!, entitlementsPort: programSaying(o.verdict) };
  const s = await seedSession(db, { now: FIXED_NOW, lastTwofaAt: FIXED_NOW });
  const google = googleEndpoint(o.grant);
  const base: ApiDeps = {
    ...deps,
    appOrigin: "https://ohmail.app",
    oauthFetch: google.fetch,
    ...(o.armed === false ? {} : {
      googleMail: {
        clientId: "client-1.apps.example", clientSecret: "secret-1", redirectUri: REDIRECT, onboarding: o.onboarding ?? true,
        ...(o.seatCap !== undefined ? { seatCap: o.seatCap } : {}),
      },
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

/** A connected mailbox whose app password its provider refuses, with a row for each direction. */
async function refusedByPassword(w: World): Promise<{ id: string; stored: () => Promise<unknown[]> }> {
  const [mb] = await w.db.insert(mailboxes).values({
    accountId: w.accountId, provider: "gmail", address: ADDRESS, authKind: "password",
    status: "error", errorCode: "auth", failedAt: FIXED_NOW, initialImportCompletedAt: FIXED_NOW,
  }).returning({ id: mailboxes.id });
  await w.db.insert(mailboxCredentials).values((["imap", "smtp"] as const).map((transport) => ({
    mailboxId: mb!.id, accountId: w.accountId, transport, secretEnc: `sealed-${transport}`, keyVersion: 1,
    meta: { host: `${transport}.gmail.com`, port: transport === "imap" ? 993 : 465, secure: true, user: ADDRESS },
  })));
  return {
    id: mb!.id,
    stored: async () => [
      await w.db.select().from(mailboxes).where(eq(mailboxes.id, mb!.id)),
      await w.db.select().from(mailboxCredentials).where(eq(mailboxCredentials.mailboxId, mb!.id)),
    ],
  };
}

describe("a sign-in started for a mailbox, across a release", () => {
  const returnTo = async (w: World, state: string) =>
    (await w.db.select().from(mailboxOauthCeremonies).where(eq(mailboxOauthCeremonies.state, state)))[0]!.returnTo;

  it("carries the mailbox's address the way the previous release's finish reads it, and this finish hands it to nobody", async () => {
    const w = await world();
    const box = await refusedByPassword(w);
    const { state } = await start(w, { mailboxId: box.id, returnTo: "/" });
    // That finish refuses every address whose key is not the one written here; it knows no mailbox id.
    const kept = new URL((await returnTo(w, state))!, "https://ohmail.app").searchParams;
    expect(Object.fromEntries(kept)).toEqual({ ohmail_google_reconnect: throttleKeysFor(w.deps.keyProvider).address(ADDRESS) });
    const res = await complete(w, w.token, state);
    expect(res.status, await res.clone().text()).toBe(200);
    expect((await json<{ returnTo: string }>(res)).returnTo).toBe("/");
  });

  it("a start for no mailbox carries none", async () => {
    const w = await world();
    for (const [asked, kept] of [["/", "/"], [undefined, null]] as const) {
      expect(await returnTo(w, (await start(w, asked === undefined ? {} : { returnTo: asked })).state)).toBe(kept);
    }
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

  it("a refusal says which sign-in it was, by a value of its own shape alone", async () => {
    const w = await world();
    const state = "s".repeat(43);
    expect((await bounce(w, `error=access_denied&state=${state}`)).searchParams.get("state")).toBe(state);
    for (const bad of ["", "&state=", "&state=short", `&state=${"x".repeat(400)}`, "&state=%3Cscript%3E"]) {
      expect((await bounce(w, `error=access_denied${bad}`)).searchParams.has("state"), bad).toBe(false);
    }
    // Also where its code is what is missing.
    expect(Object.fromEntries((await bounce(w, `state=${state}`)).searchParams)).toMatchObject({ oauth: "error", reason: "state_invalid", state });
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
    expect(await decryptMailboxCredential(w.deps.keyProvider, { ...cred!, transport: "imap" })).toBe("1//REFRESH-1");
    const events = await w.db.select({ event: authEvents.event }).from(authEvents)
      .where(eq(authEvents.accountId, w.accountId));
    expect(events).toHaveLength(1);
    expect(events[0]!.event).toMatch(/^google_mail_seat:v[0-9]+:[0-9a-f]{32}$/);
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

  it("a password mailbox signed in with Google is the same mailbox, working, and keeps no password", async () => {
    const w = await world();
    const box = await refusedByPassword(w);
    const res = await complete(w, w.token, (await start(w, { mailboxId: box.id })).state);
    expect(res.status, await res.clone().text()).toBe(200);
    const all = await w.db.select().from(mailboxes).where(eq(mailboxes.accountId, w.accountId));
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({
      id: box.id, authKind: "oauth", status: "connected", errorCode: null, failedAt: null,
      initialImportCompletedAt: FIXED_NOW,
    });
    const kept = await w.db.select().from(mailboxCredentials).where(eq(mailboxCredentials.mailboxId, box.id));
    expect(kept.map((c) => c.transport)).toEqual(["imap"]);
    expect(await decryptMailboxCredential(w.deps.keyProvider, { ...kept[0]!, transport: "imap" })).toBe("1//REFRESH-1");
  });

  it("another address's consent, a cancelled one and a refused permission each leave a password mailbox as it was", async () => {
    const other = await world({ grant: { id_token: idToken({ email: OTHER_ADDRESS, email_verified: true, sub: "other" }) } });
    const box = await refusedByPassword(other);
    const before = await box.stored();
    const res = await complete(other, other.token, (await start(other, { mailboxId: box.id })).state);
    expect(res.status).toBe(409);
    expect((await errorOf(res)).details?.reason).toBe("oauth_address_mismatch");
    expect(await box.stored()).toEqual(before);
    expect(await other.db.select().from(mailboxes).where(eq(mailboxes.accountId, other.accountId))).toHaveLength(1);

    const unticked = await world({ grant: { scope: "openid" } });
    const second = await refusedByPassword(unticked);
    const was = await second.stored();
    // The start alone, which a cancelled or lost page never gets past, changes nothing either.
    const { state } = await start(unticked, { mailboxId: second.id });
    expect(await second.stored()).toEqual(was);
    expect((await complete(unticked, unticked.token, state)).status).toBe(400);
    expect(await second.stored()).toEqual(was);
  });

  /** What a refused finish may leave behind of this account's mailboxes: nothing new, nothing changed. */
  const everything = async (w: World) => [
    await w.db.select().from(mailboxes).where(eq(mailboxes.accountId, w.accountId)).orderBy(mailboxes.id),
    await w.db.select().from(mailboxCredentials).where(eq(mailboxCredentials.accountId, w.accountId)),
  ];
  const remove = (w: World, id: string) => w.H(req("DELETE", `/mailboxes/${id}`, { bearer: w.token }));

  it("a mailbox removed while its person was at Google is not brought back, and Google is not asked", async () => {
    const w = await world();
    const box = await refusedByPassword(w);
    const { state } = await start(w, { mailboxId: box.id });
    expect((await remove(w, box.id)).status).toBe(204);
    const before = await everything(w);
    const res = await complete(w, w.token, state);
    expect(res.status, await res.clone().text()).toBe(409);
    expect((await errorOf(res)).details?.reason).toBe("mailbox_gone");
    expect(w.google.seen).toHaveLength(0);
    expect(await everything(w)).toEqual(before);
  });

  it("nor one removed while Google was being asked, nor another one connected meanwhile at the same address", async () => {
    for (const again of [false, true]) {
      const w = await world();
      const box = await refusedByPassword(w);
      const { state } = await start(w, { mailboxId: box.id });
      let before: unknown;
      const res = await w.H(req("POST", "/mail/oauth/google/complete", { bearer: w.token, body: JSON.stringify({ state, code: "4/0AUTH-CODE" }) }), {
        oauthFetch: async (...args) => {
          await remove(w, box.id);
          if (again) await refusedByPassword(w);
          before = await everything(w);
          return w.google.fetch(...args);
        },
      });
      expect(res.status, await res.clone().text()).toBe(409);
      expect((await errorOf(res)).details?.reason, String(again)).toBe("mailbox_gone");
      expect(await everything(w), String(again)).toEqual(before);
    }
  });

  it("only the session that started it finishes it: not one signed in after that one was ended, for no mailbox at all either", async () => {
    for (const named of [true, false]) {
      const w = await world();
      const box = await refusedByPassword(w);
      const { state } = await start(w, named ? { mailboxId: box.id } : {});
      const [first] = await w.db.select().from(sessions).where(eq(sessions.accountId, w.accountId));
      await w.db.update(sessions).set({ revokedAt: FIXED_NOW }).where(eq(sessions.id, first!.id));
      const next = await seedSessionFor(w.db, { accountId: w.accountId, userId: first!.userId, now: FIXED_NOW, lastTwofaAt: FIXED_NOW });
      const before = await everything(w);
      const res = await complete(w, next.token, state);
      expect(res.status, await res.clone().text()).toBe(409);
      expect((await errorOf(res)).details?.reason, String(named)).toBe("session_changed");
      expect(w.google.seen).toHaveLength(0);
      expect(await everything(w)).toEqual(before);
    }
  });

  it("a session ended while Google was being asked stores nothing", async () => {
    const w = await world();
    const { state } = await start(w);
    const res = await w.H(req("POST", "/mail/oauth/google/complete", { bearer: w.token, body: JSON.stringify({ state, code: "4/0AUTH-CODE" }) }), {
      oauthFetch: async (...args) => {
        await w.db.update(sessions).set({ revokedAt: FIXED_NOW }).where(eq(sessions.accountId, w.accountId));
        return w.google.fetch(...args);
      },
    });
    expect(res.status, await res.clone().text()).toBe(401);
    expect(await everything(w)).toEqual([[], []]);
  });

  it("a ceremony that names no session, as an earlier version wrote it, is started again", async () => {
    const w = await world();
    const { state } = await start(w);
    await w.db.update(mailboxOauthCeremonies).set({ sessionId: null } as never).where(eq(mailboxOauthCeremonies.state, state));
    const res = await complete(w, w.token, state);
    expect([res.status, (await errorOf(res)).details?.reason]).toEqual([409, "session_changed"]);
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
    expect(own.message).toBe("That Google sign-in was already used. If the mailbox still needs it, start again from Settings.");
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

  it("a repeated finish says how the mailbox it was for stands now: connected only where it is", async () => {
    const again = async (w: World, state: string) => (await errorOf(await complete(w, w.token, state))).details?.reason;
    const wrong = await world({ grant: { id_token: idToken({ email: OTHER_ADDRESS, email_verified: true, sub: "other" }) } });
    const box = await refusedByPassword(wrong);
    const first = await start(wrong, { mailboxId: box.id });
    expect((await errorOf(await complete(wrong, wrong.token, first.state))).details?.reason).toBe("oauth_address_mismatch");
    const before = await box.stored();
    expect(await again(wrong, first.state)).toBe("state_spent");
    expect(await box.stored()).toEqual(before);

    const right = await world();
    const mine = await refusedByPassword(right);
    const { state } = await start(right, { mailboxId: mine.id });
    expect((await complete(right, right.token, state)).status).toBe(200);
    expect(await again(right, state)).toBe("state_spent_connected");
    // Refused again since, and then gone: what was true once is not said any more.
    await right.db.update(mailboxes).set({ status: "error", errorCode: "auth", failedAt: FIXED_NOW }).where(eq(mailboxes.id, mine.id));
    expect(await again(right, state)).toBe("state_spent");
    await right.db.update(mailboxes).set({ status: "disabled" }).where(eq(mailboxes.id, mine.id));
    expect(await again(right, state)).toBe("mailbox_gone");
    expect(right.google.seen).toHaveLength(1);
  });

  it("an unticked Gmail permission, a missing refresh token or an unverified address stores nothing, and says which", async () => {
    for (const [reason, grant] of [
      ["missing_permissions", { scope: "openid https://www.googleapis.com/auth/userinfo.email" }],
      ["no_refresh_token", { refresh_token: undefined }],
      ["no_address", { id_token: idToken({ email: ADDRESS, email_verified: false }) }],
    ] as Array<[string, { scope?: string; refresh_token?: undefined; id_token?: string }]>) {
      const w = await world({ grant });
      const res = await complete(w, w.token, (await start(w)).state);
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect((await errorOf(res)).details?.reason).toBe(reason);
      expect(await w.db.select().from(mailboxes)).toHaveLength(0);
      expect(await w.db.select().from(mailboxCredentials)).toHaveLength(0);
      expect(await w.db.select().from(authEvents).where(eq(authEvents.accountId, w.accountId)))
        .toHaveLength(grant.id_token === undefined ? 1 : 0);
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

/** `n` addresses that signed in with Google in other accounts, as the seat count reads them. */
async function seatsSpent(db: Db, n: number): Promise<void> {
  if (n === 0) return;
  const values = Array.from({ length: n }, (_, i) => ({
    accountId: crypto.randomUUID(), provider: "gmail", address: `seat${i}@gmail.example`, authKind: "oauth" as const,
  }));
  const rows = await db.insert(mailboxes).values(values
  ).returning({ id: mailboxes.id });
  await db.insert(mailboxCredentials).values(rows.map((row, i) => ({
    mailboxId: row.id, accountId: values[i]!.accountId, transport: "imap", secretEnc: "sealed-refresh-token", keyVersion: 1,
    meta: { authType: "oauth2" },
  })));
}

describe("Gmail by Google is for paid plans where a program answers", () => {
  it("fails closed when a capped host has no entitlements composition", async () => {
    const w = await world({ seatCap: 3 });
    const res = await w.H(req("POST", "/mail/oauth/google/start", { bearer: w.token, body: "{}" }));
    expect(res.status).toBe(402);
    const err = await errorOf(res);
    expect(err.details?.reason).toBe("paid_plan_required");
    expect(err.message).not.toContain("upgrade");
    expect(await w.db.select().from(mailboxOauthCeremonies)).toHaveLength(0);
  });

  it("a trial's start is refused 402 and mints nothing; a paid account's is admitted", async () => {
    const trial = await world({ verdict: TRIAL });
    const res = await trial.H(req("POST", "/mail/oauth/google/start", { bearer: trial.token, body: "{}" }));
    expect(res.status).toBe(402);
    const err = await errorOf(res);
    expect(err.code).toBe("payment_required");
    expect(err.details?.reason).toBe("paid_plan_required");
    expect(await trial.db.select().from(mailboxOauthCeremonies)).toHaveLength(0);

    const paid = await world({ verdict: PAID });
    await start(paid);
  });

  it("a reconnect refuses a different Google address after recording the spent seat", async () => {
    const w = await world({ verdict: PAID, grant: {
      id_token: idToken({ email: OTHER_ADDRESS, email_verified: true, sub: "other" }),
    } });
    const [mb] = await w.db.insert(mailboxes).values({
      accountId: w.accountId, provider: "gmail", address: ADDRESS, authKind: "oauth",
    }).returning({ id: mailboxes.id });
    await w.db.insert(mailboxCredentials).values({
      mailboxId: mb!.id, accountId: w.accountId, transport: "imap", secretEnc: "sealed-refresh-token", keyVersion: 1,
      meta: { authType: "oauth2" },
    });
    const { state } = await start(w, { mailboxId: mb!.id });
    const res = await complete(w, w.token, state);
    expect(res.status).toBe(409);
    expect((await errorOf(res)).details?.reason).toBe("oauth_address_mismatch");
    expect(await w.db.select().from(authEvents).where(eq(authEvents.accountId, w.accountId))).toHaveLength(1);
  });

  it("a cancelled trial in its last day is not paid; an account that has paid is, in its grace too", async () => {
    const neverPaid = await world({ verdict: { ok: true, limits: LIMITS, lifecycle: lifecycle("grace", false) } });
    expect((await neverPaid.H(req("POST", "/mail/oauth/google/start", { bearer: neverPaid.token, body: "{}" }))).status).toBe(402);
    const dunning = await world({ verdict: { ok: true, limits: LIMITS, lifecycle: lifecycle("grace", true) } });
    await start(dunning);
  });

  it("uses the paid entitlement for past_due the same way as other paid features", async () => {
    const paid = await world({ verdict: { ok: true, limits: LIMITS, lifecycle: lifecycle("past_due", true) } });
    await start(paid);
    const neverPaid = await world({ verdict: { ok: true, limits: LIMITS, lifecycle: lifecycle("past_due", false) } });
    expect((await neverPaid.H(req("POST", "/mail/oauth/google/start", { bearer: neverPaid.token, body: "{}" }))).status)
      .toBe(402);
  });

  it("a ceremony that reaches complete on a trial stores nothing", async () => {
    const w = await world({ verdict: PAID });
    const { state } = await start(w);
    const res = await complete(w, w.token, state);
    expect(res.status, await res.clone().text()).toBe(201);
    const t = await world({ verdict: PAID });
    const { state: s2 } = await start(t);
    t.deps.services = { ...t.deps.services!, entitlementsPort: programSaying(TRIAL) };
    const refused = await t.H(req("POST", "/mail/oauth/google/complete", { bearer: t.token, body: JSON.stringify({ state: s2, code: "4/0AUTH-CODE" }) }), { services: t.deps.services });
    expect(refused.status).toBe(402);
    expect(await t.db.select().from(mailboxes).where(eq(mailboxes.accountId, t.accountId))).toHaveLength(0);
    expect(await t.db.select().from(authEvents).where(eq(authEvents.accountId, t.accountId))).toHaveLength(1);
  });

  it("refuses the verifier's trial sequence at the mailbox door and the Google door", async () => {
    const w = await world({ verdict: TRIAL });
    const post = await w.H(req("POST", "/mailboxes", {
      bearer: w.token, headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "gmail", address: ADDRESS, authKind: "oauth" }),
    }));
    expect(post.status).toBe(400);
    const startRes = await w.H(req("POST", "/mail/oauth/google/start", { bearer: w.token, body: "{}" }));
    expect(startRes.status).toBe(402);
    expect(await w.db.select().from(mailboxes).where(eq(mailboxes.accountId, w.accountId))).toHaveLength(0);
  });

  it("availability names the gate: open for paid, paid_plan for a trial", async () => {
    for (const [verdict, gate] of [[PAID, "open"], [TRIAL, "paid_plan"]] as const) {
      const w = await world({ verdict });
      const body = await json<{ available: boolean; gate: string }>(await w.H(req("GET", "/mail/oauth/google/availability", { bearer: w.token })));
      expect(body).toEqual({ available: true, gate });
    }
  });

  it("a server with no program (self-hosted) is not gated", async () => {
    const w = await world();
    await start(w);
    const body = await json<{ gate: string }>(await w.H(req("GET", "/mail/oauth/google/availability", { bearer: w.token })));
    expect(body.gate).toBe("open");
  });
});

describe("the lifetime seats of an unverified Google project", () => {
  it("ignores an OAuth mailbox row without its stored credential", async () => {
    const w = await world({ verdict: PAID, seatCap: 1 });
    await w.db.insert(mailboxes).values({
      accountId: crypto.randomUUID(), provider: "gmail", address: "forged@gmail.example", authKind: "oauth",
    });
    await start(w);
  });

  it("at the cap a new sign-in is refused at start and availability says full; one below, it is admitted", async () => {
    const full = await world({ verdict: PAID, seatCap: 3 });
    await seatsSpent(full.db, 3);
    const res = await full.H(req("POST", "/mail/oauth/google/start", { bearer: full.token, body: "{}" }));
    expect(res.status).toBe(409);
    expect((await errorOf(res)).details?.reason).toBe("google_seats_full");
    const avail = await json<{ gate: string }>(await full.H(req("GET", "/mail/oauth/google/availability", { bearer: full.token })));
    expect(avail.gate).toBe("full");

    const room = await world({ verdict: PAID, seatCap: 3 });
    await seatsSpent(room.db, 2);
    await start(room);
  });

  it("a disconnected Google mailbox still holds its seat, and one address in two places is one seat", async () => {
    const w = await world({ verdict: PAID, seatCap: 3 });
    const seeded = await w.db.insert(mailboxes).values([
      { accountId: crypto.randomUUID(), provider: "gmail", address: "Same@gmail.example", authKind: "oauth" },
      { accountId: crypto.randomUUID(), provider: "gmail", address: "same@gmail.example", authKind: "oauth", status: "disabled" },
      { accountId: crypto.randomUUID(), provider: "gmail", address: "gone@gmail.example", authKind: "oauth", status: "disabled" },
      { accountId: crypto.randomUUID(), provider: "gmail", address: "pw@gmail.example", authKind: "password" },
    ]).returning({ id: mailboxes.id, accountId: mailboxes.accountId });
    await w.db.insert(mailboxCredentials).values(seeded.slice(0, 3).map((row) => ({
      mailboxId: row.id, accountId: row.accountId, transport: "imap", secretEnc: "sealed-refresh-token", keyVersion: 1,
      meta: { authType: "oauth2" },
    })));
    await start(w);
    await seatsSpent(w.db, 1);
    expect((await w.H(req("POST", "/mail/oauth/google/start", { bearer: w.token, body: "{}" }))).status).toBe(409);
  });

  it("existing connections keep working at the cap: signing in again spends nothing, also on a trial", async () => {
    const w = await world({ verdict: PAID, seatCap: 2 });
    await complete(w, w.token, (await start(w)).state);
    await seatsSpent(w.db, 1);
    const [mb] = await w.db.select().from(mailboxes).where(eq(mailboxes.accountId, w.accountId));
    w.deps.services = { ...w.deps.services!, entitlementsPort: programSaying(TRIAL) };
    const again = await w.H(req("POST", "/mail/oauth/google/start", { bearer: w.token, body: JSON.stringify({ mailboxId: mb!.id }) }), { services: w.deps.services });
    expect(again.status, await again.clone().text()).toBe(201);
    const { state } = await json<{ state: string }>(again);
    const done = await w.H(req("POST", "/mail/oauth/google/complete", { bearer: w.token, body: JSON.stringify({ state, code: "4/0AUTH-CODE" }) }), { services: w.deps.services });
    expect(done.status, await done.clone().text()).toBe(200);
  });

  it("a ceremony started below the cap that completes above it for a new address stores nothing", async () => {
    const w = await world({ verdict: PAID, seatCap: 2 });
    await seatsSpent(w.db, 1);
    const { state } = await start(w);
    await seatsSpent(w.db, 1);
    // seatsSpent reuses its addresses: one more distinct one fills the cap.
    const [late] = await w.db.insert(mailboxes).values({ accountId: crypto.randomUUID(), provider: "gmail", address: "late@gmail.example", authKind: "oauth" })
      .returning({ id: mailboxes.id, accountId: mailboxes.accountId });
    await w.db.insert(mailboxCredentials).values({
      mailboxId: late!.id, accountId: late!.accountId, transport: "imap", secretEnc: "sealed-refresh-token", keyVersion: 1,
      meta: { authType: "oauth2" },
    });
    const res = await complete(w, w.token, state);
    expect(res.status).toBe(409);
    expect(await w.db.select().from(mailboxes).where(eq(mailboxes.accountId, w.accountId))).toHaveLength(0);
  });

  it("a host with no cap counts nothing", async () => {
    const w = await world({ verdict: PAID });
    await seatsSpent(w.db, 120);
    await start(w);
  });
});
