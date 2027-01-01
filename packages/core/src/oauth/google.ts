// Google's OAuth2 client for Gmail over IMAP and SMTP: the authorize address, the code exchange, the
// refresh, and the revoke. In CORE for the same reason as the Microsoft client: the worker depends on
// core + db only and mints access tokens to open IMAP. The endpoints are constants and never come from
// data, so a stored value can never turn a refresh into a POST of a refresh token to another host. A
// Google outage is never a bad credential: `invalid_grant` is the only auth verdict, the rest is
// "retry later" or "our client", read with the Microsoft client's error classes so the worker's
// classifier and the UI need nothing new.
import { mailboxCredentialAssociatedData } from "../mailbox-credential-binding.js";
import type { KeyProvider } from "../crypto.js";
import type { AccessTokenFetcherFactory, OAuthTokenProvider } from "../adapters/imap-auth.js";
import {
  OAuthClientRefusedError, OAuthConfigError, OAuthExchangeFailedError, OAuthProviderUnavailableError,
  OAuthReauthRequiredError, type FetchLike, type UpdateSecretPort,
} from "./microsoft.js";
import { askProvider, brokeOff } from "./ask.js";

export const GOOGLE_AUTHORIZE_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
export const GOOGLE_REVOKE_ENDPOINT = "https://oauth2.googleapis.com/revoke";

/** The one scope that lets IMAP and SMTP sign in with a Google token. Restricted by Google. */
export const GOOGLE_MAIL_SCOPE = "https://mail.google.com/";

/** What the mailbox sign-in asks for: the account's address (`openid email`) and Gmail. Nothing else. */
export const GOOGLE_MAIL_SCOPES: readonly string[] = ["openid", "email", GOOGLE_MAIL_SCOPE];

/** The mailbox's IMAP and SMTP, fixed by the token issuer: a Google token is only good at Google. */
export const GMAIL_OAUTH_PRESET = {
  provider: "gmail",
  imap: { host: "imap.gmail.com", port: 993, secure: true },
  smtp: { host: "smtp.gmail.com", port: 465, secure: true },
} as const;

/** The PKCE method (RFC 7636): the challenge is the SHA-256 of the verifier. The plain method is never asked for. */
const PROOF_METHOD = "S" + "256";

/** Google's tokens are a few hundred characters; nothing longer is taken. */
const MAX_TOKEN_CHARS = 4096;

export interface GoogleAuthorizeParams {
  clientId: string;
  /** EXACTLY the URI the exchange replays. Google compares the two. */
  redirectUri: string;
  state: string;
  codeChallenge: string;
  /** Preselects the account on a reconnect. The mailbox written is decided by the `id_token`, never by this. */
  loginHint?: string;
}

/**
 * The address a person is sent to. `access_type=offline` + `prompt=consent` return a refresh token on
 * every consent (Google hands none out on a repeated consent otherwise); `select_account` shows the
 * account picker, so a browser signed in to two Google accounts never connects the wrong one silently.
 * No `include_granted_scopes`: the calendar shares this client, and its grant stays out of this token.
 */
export function buildGoogleMailAuthorizeUrl(p: GoogleAuthorizeParams): string {
  if (!p.redirectUri.startsWith("https://")) throw new OAuthConfigError("redirect_uri", "Google's mailbox sign-in returns to an https address");
  const url = new URL(GOOGLE_AUTHORIZE_ENDPOINT);
  url.searchParams.set("client_id", p.clientId);
  url.searchParams.set("redirect_uri", p.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", GOOGLE_MAIL_SCOPES.join(" "));
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent select_account");
  url.searchParams.set("state", p.state);
  url.searchParams.set("code_challenge", p.codeChallenge);
  url.searchParams.set("code_challenge_method", PROOF_METHOD);
  if (p.loginHint) url.searchParams.set("login_hint", p.loginHint);
  return url.toString();
}

/** What Google's consent page can report on its way back, as the closed set the app has sentences for. */
export type GoogleConsentFailure = "admin_consent_required" | "consent_declined" | "consent_failed";

/**
 * Classify the authorize endpoint's error redirect. A Workspace policy is tested BEFORE `access_denied`:
 * an administrator's block is not the person's own "no", and telling them they declined would be false.
 */
export function classifyGoogleConsentFailure(error: string | null): GoogleConsentFailure {
  const e = (error ?? "").trim().toLowerCase();
  if (e === "admin_policy_enforced" || e === "org_internal") return "admin_consent_required";
  if (e === "access_denied") return "consent_declined";
  return "consent_failed";
}

const form = (fields: Record<string, string>): string => new URLSearchParams(fields).toString();
const POST_HEADERS = { "content-type": "application/x-www-form-urlencoded", accept: "application/json" };

/** One POST to a fixed Google endpoint. A thrown fetch carries no verdict: it is an outage. */
async function post(fetch: FetchLike, url: string, body: string): Promise<Awaited<ReturnType<FetchLike>>> {
  try {
    return await askProvider(fetch, url, { method: "POST", headers: POST_HEADERS, body });
  } catch (err) {
    throw new OAuthProviderUnavailableError(`token endpoint unreachable: ${(err as Error)?.name ?? "error"}`);
  }
}

/** Google's own word for a refusal: "" without one, null where the answer broke off. */
async function errorWord(res: Awaited<ReturnType<FetchLike>>): Promise<string | null> {
  try {
    const body = (await res.json()) as { error?: unknown } | null;
    return typeof body?.error === "string" && /^[a-z_]{1,40}$/.test(body.error) ? body.error : "";
  } catch (err) {
    return brokeOff(err) ? null : "";
  }
}

const tokenOf = (v: unknown): string | null =>
  typeof v === "string" && v.length > 0 && v.length <= MAX_TOKEN_CHARS ? v : null;

export interface GoogleExchangeParams {
  code: string;
  codeVerifier: string;
  redirectUri: string;
  clientId: string;
  clientSecret: string;
  fetch: FetchLike;
}

export interface GoogleExchangeResult {
  accessToken: string;
  refreshToken: string | null;
  expiresAtMs: number;
  idToken: string | null;
  /** The permissions Google says it granted. Google's consent lets a person untick one. */
  scope: string;
}

/**
 * Redeem the code. As with Microsoft, a refused code is a verdict about THIS ATTEMPT
 * ({@link OAuthExchangeFailedError}), never the re-auth verdict about a stored credential.
 */
export async function exchangeGoogleMailCode(
  p: GoogleExchangeParams, now: () => number = Date.now,
): Promise<GoogleExchangeResult> {
  if (!p.clientId.trim() || !p.clientSecret.trim()) {
    throw new OAuthConfigError("OHCAL_GOOGLE_CLIENT_ID", "the Google client is not configured");
  }
  const startedAt = now();
  const res = await post(p.fetch, GOOGLE_TOKEN_ENDPOINT, form({
    grant_type: "authorization_code",
    code: p.code,
    code_verifier: p.codeVerifier,
    redirect_uri: p.redirectUri,
    client_id: p.clientId,
    client_secret: p.clientSecret,
  }));
  if (res.status >= 500) throw new OAuthProviderUnavailableError(`token endpoint returned ${res.status}`);
  if (!res.ok) {
    const error = await errorWord(res);
    if (error === null) throw new OAuthProviderUnavailableError(`token endpoint's answer broke off (${res.status})`);
    throw new OAuthExchangeFailedError(error || "unknown_error", res.status);
  }
  let ok: Record<string, unknown>;
  try { ok = ((await res.json()) ?? {}) as Record<string, unknown>; } catch {
    throw new OAuthProviderUnavailableError("token endpoint returned an unparseable success body");
  }
  const accessToken = tokenOf(ok.access_token);
  if (!accessToken) throw new OAuthProviderUnavailableError("token endpoint returned no access_token");
  const expiresIn = typeof ok.expires_in === "number" && Number.isFinite(ok.expires_in) ? ok.expires_in : 3600;
  return {
    accessToken,
    refreshToken: tokenOf(ok.refresh_token),
    expiresAtMs: startedAt + expiresIn * 1000,
    idToken: tokenOf(ok.id_token),
    scope: typeof ok.scope === "string" ? ok.scope : "",
  };
}

/** Does the grant include Gmail? Without it IMAP and SMTP refuse the token. */
export function grantsGoogleMail(scope: string): boolean {
  return scope.split(/\s+/).includes(GOOGLE_MAIL_SCOPE);
}

/**
 * The mailbox address, from the `id_token`'s `email` claim, and only when Google says it verified it.
 * Unsigned read, as the Microsoft door's: the token came back in the body of our own TLS POST to a
 * fixed endpoint (OIDC Core 3.1.3.7), and nothing but the address is read from it.
 */
export function googleAddressFromIdToken(idToken: string | null): string | null {
  if (!idToken) return null;
  const parts = idToken.split(".");
  if (parts.length < 2) return null;
  let claims: Record<string, unknown>;
  try {
    claims = JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
  const email = claims.email;
  if (claims.email_verified !== true && claims.email_verified !== "true") return null;
  return typeof email === "string" && email.includes("@") && !/\s/.test(email) && email.length <= 320 ? email.trim() : null;
}

export interface GoogleRefreshResult {
  accessToken: string;
  expiresAtMs: number;
  /** Only when Google rotated it. */
  refreshToken?: string;
}

/** 4xx words that are the provider's trouble, not a verdict on the grant or on our client. */
const NOT_OUR_CLIENT_4XX: ReadonlySet<string> = new Set(["temporarily_unavailable", "server_error", "rate_limit_exceeded"]);
/** Words that end the grant: the person or their administrator must sign in again. */
const REAUTH_WORDS: ReadonlySet<string> = new Set(["invalid_grant", "admin_policy_enforced"]);

/** The refresh grant, with the Microsoft client's mapping: only a dead grant is auth. */
export async function refreshGoogleAccessToken(
  p: { refreshToken: string; clientId: string; clientSecret: string; fetch: FetchLike },
  now: () => number = Date.now,
): Promise<GoogleRefreshResult> {
  const startedAt = now();
  const res = await post(p.fetch, GOOGLE_TOKEN_ENDPOINT, form({
    grant_type: "refresh_token",
    refresh_token: p.refreshToken,
    client_id: p.clientId,
    client_secret: p.clientSecret,
  }));
  if (res.status >= 500) throw new OAuthProviderUnavailableError(`token endpoint returned ${res.status}`);
  if (!res.ok) {
    const error = (await errorWord(res)) ?? "";
    if (REAUTH_WORDS.has(error)) throw new OAuthReauthRequiredError(null);
    if (res.status === 408 || res.status === 429 || !error || NOT_OUR_CLIENT_4XX.has(error)) {
      throw new OAuthProviderUnavailableError(`token endpoint rejected the grant (${res.status})`);
    }
    throw new OAuthClientRefusedError(error, res.status);
  }
  let ok: Record<string, unknown>;
  try { ok = ((await res.json()) ?? {}) as Record<string, unknown>; } catch {
    throw new OAuthProviderUnavailableError("token endpoint returned an unparseable success body");
  }
  const accessToken = tokenOf(ok.access_token);
  if (!accessToken) throw new OAuthProviderUnavailableError("token endpoint returned no access_token");
  const expiresIn = typeof ok.expires_in === "number" && Number.isFinite(ok.expires_in) ? ok.expires_in : 3600;
  const rotated = tokenOf(ok.refresh_token);
  return { accessToken, expiresAtMs: startedAt + expiresIn * 1000, ...(rotated ? { refreshToken: rotated } : {}) };
}

/**
 * Revoke a grant at Google. `revoked` also for a token Google no longer knows (400 `invalid_token`):
 * there is nothing left to end. `failed` for anything else; a removal never waits on it or undoes itself.
 */
export async function revokeGoogleToken(p: { token: string; fetch: FetchLike }): Promise<"revoked" | "failed"> {
  let res: Awaited<ReturnType<FetchLike>>;
  try {
    res = await askProvider(p.fetch, GOOGLE_REVOKE_ENDPOINT, { method: "POST", headers: POST_HEADERS, body: form({ token: p.token }) });
  } catch {
    return "failed";
  }
  if (res.ok) return "revoked";
  if (res.status === 400 && (await errorWord(res)) === "invalid_token") return "revoked";
  return "failed";
}

/** The Google client as a host resolves it at token time. Empty strings: not configured here. */
export interface GoogleClientCredentials {
  clientId: string;
  clientSecret: string;
}

export interface GoogleOAuthRuntime<Dial = void> {
  /** Resolved at token time, so a host that changes its client needs no new provider. */
  resolveClient: () => Promise<GoogleClientCredentials> | GoogleClientCredentials;
  keyProvider: KeyProvider;
  updateSecret: UpdateSecretPort<Dial>;
  fetch: FetchLike;
  now?: () => number;
  /** Refresh when the cached token has less than this left. Default 5 min + 120 s skew. */
  refreshMarginMs?: number;
}

const DEFAULT_MARGIN_MS = 5 * 60_000 + 120_000;

/** Mints and caches Google access tokens per mailbox, as `MicrosoftTokenProvider` does for Microsoft. */
export class GoogleTokenProvider<Dial = void> implements OAuthTokenProvider<Dial> {
  private readonly cache = new Map<string, { accessToken: string; expiresAtMs: number }>();
  constructor(private readonly rt: GoogleOAuthRuntime<Dial>) {}

  forMailbox(mailboxId: string, dial: Dial): AccessTokenFetcherFactory {
    return ({ refreshToken, provider }) => {
      if (provider !== "google") {
        throw new OAuthConfigError("provider", `GoogleTokenProvider cannot serve provider ${provider}`);
      }
      return () => this.accessToken(mailboxId, dial, refreshToken);
    };
  }

  private async accessToken(mailboxId: string, dial: Dial, refreshToken: string): Promise<string> {
    const now = (this.rt.now ?? Date.now)();
    const cached = this.cache.get(mailboxId);
    if (cached && cached.expiresAtMs - now > (this.rt.refreshMarginMs ?? DEFAULT_MARGIN_MS)) return cached.accessToken;
    const client = await this.rt.resolveClient();
    if (!client.clientId.trim() || !client.clientSecret.trim()) {
      throw new OAuthConfigError("OHCAL_GOOGLE_CLIENT_ID", "a Google mailbox needs OHCAL_GOOGLE_CLIENT_ID and OHCAL_GOOGLE_CLIENT_SECRET, which are not set");
    }
    const res = await refreshGoogleAccessToken({ refreshToken, ...client, fetch: this.rt.fetch }, this.rt.now ?? Date.now);
    if (res.refreshToken) {
      const rotated = res.refreshToken;
      await this.rt.updateSecret(mailboxId, (row) => this.rt.keyProvider.encrypt(rotated, mailboxCredentialAssociatedData(row)), dial);
    }
    this.cache.set(mailboxId, { accessToken: res.accessToken, expiresAtMs: res.expiresAtMs });
    return res.accessToken;
  }
}
