import { describe, expect, it } from "vitest";
import {
  buildGoogleMailAuthorizeUrl, classifyGoogleConsentFailure, exchangeGoogleMailCode, googleAddressFromIdToken,
  grantsGoogleMail, refreshGoogleAccessToken, revokeGoogleToken, GoogleTokenProvider,
  GOOGLE_REVOKE_ENDPOINT, GOOGLE_TOKEN_ENDPOINT, OAuthClientRefusedError, OAuthExchangeFailedError,
  OAuthProviderUnavailableError, OAuthReauthRequiredError, type FetchLike,
} from "../src/index.js";
import { mailboxCredentialAssociatedData } from "../src/mailbox-credential-binding.js";
import { buildImapAuth, oauthTokenProviders, UnsupportedAuthTypeError, type OAuthTokenProvider } from "../src/adapters/imap-auth.js";
import { StaticKeyProvider, type KeyProvider } from "../src/crypto.js";

/**
 * GOOGLE'S MAILBOX SIGN-IN, the client half: the address a person is sent to, the trade of the code, the
 * renewal and the revoke, each driven against a stubbed token endpoint. What matters is the verdict each
 * answer becomes: only a dead grant may ever read as "sign in again".
 */

const answer = (status: number, body: unknown): Awaited<ReturnType<FetchLike>> => ({
  ok: status >= 200 && status < 300, status,
  json: async () => body, text: async () => JSON.stringify(body),
});

function endpoint(reply: (url: string, form: URLSearchParams) => Awaited<ReturnType<FetchLike>>) {
  const calls: Array<{ url: string; form: URLSearchParams }> = [];
  const fetch: FetchLike = async (url, init) => {
    const form = new URLSearchParams(init.body);
    calls.push({ url, form });
    return reply(url, form);
  };
  return { fetch, calls };
}

const b64u = (s: string): string => Buffer.from(s, "utf8").toString("base64url");
const idToken = (claims: Record<string, unknown>): string => `x.${b64u(JSON.stringify(claims))}.x`;

describe("the authorize address", () => {
  it("asks for exactly openid, email and Gmail, offline, with consent and the account picker, over PKCE", () => {
    const u = new URL(buildGoogleMailAuthorizeUrl({
      clientId: "client-1", redirectUri: "https://api.ohmail.app/mail/oauth/google/callback",
      state: "s".repeat(43), codeChallenge: "c".repeat(43), loginHint: "mila@lichtgrat.example",
    }));
    expect(u.origin + u.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(u.searchParams.get("scope")).toBe("openid email https://mail.google.com/");
    expect(u.searchParams.get("redirect_uri")).toBe("https://api.ohmail.app/mail/oauth/google/callback");
    expect(u.searchParams.get("response_type")).toBe("code");
    expect(u.searchParams.get("access_type")).toBe("offline");
    expect(u.searchParams.get("prompt")).toBe("consent select_account");
    expect(u.searchParams.get("code_challenge_method")).toBe(`S${256}`);
    expect(u.searchParams.get("login_hint")).toBe("mila@lichtgrat.example");
    // The calendar shares this client: its grant must not ride into the mailbox token.
    expect(u.searchParams.has("include_granted_scopes")).toBe(false);
  });

  it("a Workspace policy is the administrator's block, never the person's own no", () => {
    expect(classifyGoogleConsentFailure("admin_policy_enforced")).toBe("admin_consent_required");
    expect(classifyGoogleConsentFailure("org_internal")).toBe("admin_consent_required");
    expect(classifyGoogleConsentFailure("access_denied")).toBe("consent_declined");
    expect(classifyGoogleConsentFailure("invalid_request")).toBe("consent_failed");
  });
});

describe("the code exchange", () => {
  it("sends the confidential client with the verifier and the exact redirect, and reads the grant", async () => {
    const e = endpoint(() => answer(200, {
      access_token: "AT-1", refresh_token: "RT-1", expires_in: 3599, scope: "openid https://mail.google.com/ email",
      id_token: idToken({ email: "mila@lichtgrat.example", email_verified: true }),
    }));
    const out = await exchangeGoogleMailCode({
      code: "CODE", codeVerifier: "VERIFIER", redirectUri: "https://api.ohmail.app/mail/oauth/google/callback",
      clientId: "client-1", clientSecret: "secret-1", fetch: e.fetch,
    }, () => 1_000);
    expect(e.calls[0]!.url).toBe(GOOGLE_TOKEN_ENDPOINT);
    expect(Object.fromEntries(e.calls[0]!.form)).toEqual({
      grant_type: "authorization_code", code: "CODE", code_verifier: "VERIFIER",
      redirect_uri: "https://api.ohmail.app/mail/oauth/google/callback", client_id: "client-1", client_secret: "secret-1",
    });
    expect(out).toMatchObject({ accessToken: "AT-1", refreshToken: "RT-1", expiresAtMs: 1_000 + 3_599_000 });
    expect(grantsGoogleMail(out.scope)).toBe(true);
    expect(googleAddressFromIdToken(out.idToken)).toBe("mila@lichtgrat.example");
  });

  it("a refused code is this attempt's failure, a 5xx is an outage", async () => {
    const base = { code: "C", codeVerifier: "V", redirectUri: "https://x.example/cb", clientId: "i", clientSecret: "s" };
    await expect(exchangeGoogleMailCode({ ...base, fetch: endpoint(() => answer(400, { error: "invalid_grant" })).fetch }))
      .rejects.toBeInstanceOf(OAuthExchangeFailedError);
    await expect(exchangeGoogleMailCode({ ...base, fetch: endpoint(() => answer(503, {})).fetch }))
      .rejects.toBeInstanceOf(OAuthProviderUnavailableError);
  });

  it("an unticked Gmail permission and an unverified address are no sign-in", () => {
    expect(grantsGoogleMail("openid email")).toBe(false);
    expect(googleAddressFromIdToken(idToken({ email: "mila@lichtgrat.example", email_verified: false }))).toBeNull();
    expect(googleAddressFromIdToken(idToken({ email: "mila@lichtgrat.example" }))).toBeNull();
  });
});

describe("the renewal", () => {
  const refresh = (status: number, body: unknown) =>
    refreshGoogleAccessToken({ refreshToken: "RT", clientId: "i", clientSecret: "s", fetch: endpoint(() => answer(status, body)).fetch });

  it("only a dead grant asks the person to sign in again", async () => {
    await expect(refresh(400, { error: "invalid_grant" })).rejects.toBeInstanceOf(OAuthReauthRequiredError);
    await expect(refresh(400, { error: "invalid_grant" })).rejects.toMatchObject({ code: "OAUTH_INVALID_GRANT" });
  });

  it("an outage, a throttle and our own refused client are never the mailbox's credential", async () => {
    await expect(refresh(500, {})).rejects.toBeInstanceOf(OAuthProviderUnavailableError);
    await expect(refresh(429, { error: "rate_limit_exceeded" })).rejects.toBeInstanceOf(OAuthProviderUnavailableError);
    await expect(refresh(401, { error: "invalid_client" })).rejects.toBeInstanceOf(OAuthClientRefusedError);
  });
});

describe("the revoke", () => {
  it("posts the token to Google's revoke endpoint; a token Google no longer knows is revoked too", async () => {
    const ok = endpoint(() => answer(200, {}));
    expect(await revokeGoogleToken({ token: "RT-1", fetch: ok.fetch })).toBe("revoked");
    expect(ok.calls[0]!.url).toBe(GOOGLE_REVOKE_ENDPOINT);
    expect(ok.calls[0]!.form.get("token")).toBe("RT-1");
    expect(await revokeGoogleToken({ token: "RT-1", fetch: endpoint(() => answer(400, { error: "invalid_token" })).fetch })).toBe("revoked");
    expect(await revokeGoogleToken({ token: "RT-1", fetch: endpoint(() => answer(503, {})).fetch })).toBe("failed");
    expect(await revokeGoogleToken({ token: "RT-1", fetch: async () => { throw new Error("down"); } })).toBe("failed");
  });
});

const plainKeys: KeyProvider = {
  encrypt: async (plain: string) => ({ ciphertext: `sealed:${plain}`, keyVersion: 1 }),
  decrypt: async (ct: string) => ct.replace(/^sealed:/, ""),
} as unknown as KeyProvider;

describe("one token source per host", () => {
  it("a Google credential becomes an XOAUTH2 auth whose token comes from Google, never a password", async () => {
    const e = endpoint(() => answer(200, { access_token: "AT-G", expires_in: 3600 }));
    const google = new GoogleTokenProvider({
      resolveClient: () => ({ clientId: "i", clientSecret: "s" }), keyProvider: plainKeys,
      updateSecret: async () => undefined, fetch: e.fetch,
    });
    const neverMicrosoft: OAuthTokenProvider = {
      forMailbox: () => () => () => { throw new Error("the Microsoft source was asked for a Google mailbox"); },
    };
    const both = oauthTokenProviders({ microsoft: neverMicrosoft, google });
    const auth = buildImapAuth({ user: "mila@lichtgrat.example", authType: "oauth2", provider: "google" }, "RT-1", both.forMailbox("mbx-1", undefined));
    expect("pass" in auth).toBe(false);
    expect(auth).toMatchObject({ user: "mila@lichtgrat.example", provider: "google" });
    expect(await (auth as { fetchAccessToken: () => Promise<string> }).fetchAccessToken()).toBe("AT-G");
    expect(e.calls[0]!.form.get("refresh_token")).toBe("RT-1");
  });

  it("a provider this host was not given refuses by name", () => {
    const only = oauthTokenProviders({});
    expect(() => buildImapAuth({ authType: "oauth2", provider: "google" }, "RT", only.forMailbox("m", undefined)))
      .toThrow(UnsupportedAuthTypeError);
    expect(() => buildImapAuth({ authType: "oauth2", provider: "yahoo" }, "RT", only.forMailbox("m", undefined)))
      .toThrow(UnsupportedAuthTypeError);
  });

  it("a renewal inside the margin is served from the cache; one past it asks Google again", async () => {
    let now = 0;
    let n = 0;
    const e = endpoint(() => answer(200, { access_token: `AT-${++n}`, expires_in: 3600 }));
    const google = new GoogleTokenProvider({
      resolveClient: () => ({ clientId: "i", clientSecret: "s" }), keyProvider: plainKeys,
      updateSecret: async () => undefined, fetch: e.fetch, now: () => now,
    });
    const token = google.forMailbox("m", undefined)({ refreshToken: "RT", tenant: "", provider: "google" });
    expect(await token()).toBe("AT-1");
    now = 60_000;
    expect(await token()).toBe("AT-1");
    now = 3_600_000 - 60_000;
    expect(await token()).toBe("AT-2");
    expect(e.calls).toHaveLength(2);
  });

  it("a rotated refresh token is sealed and kept", async () => {
    const kept: string[] = [];
    const keys = StaticKeyProvider.fromSecret(Buffer.alloc(32, 81), 1);
    const binding = { accountId: "account", mailboxId: "m", transport: "imap" as const, meta: { host: "imap.test" } };
    const google = new GoogleTokenProvider({
      resolveClient: () => ({ clientId: "i", clientSecret: "s" }), keyProvider: keys,
      updateSecret: async (mailboxId, seal) => { kept.push((await seal({ ...binding, mailboxId })).ciphertext); }, fetch: endpoint(() => answer(200, { access_token: "AT", refresh_token: "RT-2" })).fetch,
    });
    await google.forMailbox("m", undefined)({ refreshToken: "RT-1", tenant: "", provider: "google" })();
    expect(kept).toHaveLength(1);
    expect(await keys.decrypt(kept[0]!, 1, mailboxCredentialAssociatedData(binding))).toBe("RT-2");
    await expect(keys.decrypt(kept[0]!, 1, mailboxCredentialAssociatedData({ ...binding, mailboxId: "other" }))).rejects.toThrow();
  });
});
