import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { ImapFlow } from "imapflow";
import { ImapAdapter, buildImapAuth, oauthTokenProviders, parseRef } from "../../src/adapters/imap.js";
import type { ImapConfig, ImapCursor } from "../../src/adapters/imap-types.js";
import { GoogleTokenProvider, type FetchLike } from "../../src/index.js";
import type { KeyProvider } from "../../src/crypto.js";
import { eml, greenmailConfig } from "./_imapenv.js";
import { startGmailLikePair, type GmailLikePair } from "./_gmail-like.js";

/**
 * A GMAIL MAILBOX SIGNED IN WITH GOOGLE, over real sockets: GreenMail behind the Gmail-like relay, which
 * takes `AUTHENTICATE XOAUTH2` and admits only the access tokens the stubbed Google token endpoint has
 * issued and not yet withdrawn, as Gmail does. The credential is what the server stores: a refresh token
 * under `authType: "oauth2"`, `provider: "google"`, turned into a dial by `buildImapAuth` and the host's
 * one token source. No real Google account is touched.
 */

const opened: Array<{ close(): Promise<void> }> = [];
afterEach(async () => {
  for (const o of opened.splice(0).reverse()) await o.close().catch(() => undefined);
});

const keys: KeyProvider = {
  encrypt: async (plain: string) => ({ ciphertext: `sealed:${plain}`, keyVersion: 1 }),
  decrypt: async (ct: string) => ct.replace(/^sealed:/, ""),
} as unknown as KeyProvider;

/** Google's token endpoint, stubbed: each renewal issues a fresh access token, and `revoke()` ends the grant. */
function googleStub() {
  const live = new Set<string>();
  let n = 0;
  let revoked = false;
  const renewals: string[] = [];
  const fetch: FetchLike = async (url, init) => {
    expect(url).toBe("https://oauth2.googleapis.com/token");
    const form = new URLSearchParams(init.body);
    renewals.push(form.get("refresh_token") ?? "");
    const body = revoked || form.get("refresh_token") !== "RT-google-1"
      ? { status: 400, json: { error: "invalid_grant", error_description: "Token has been expired or revoked." } }
      : (() => { const token = `ya29.AT-${++n}`; live.add(token); return { status: 200, json: { access_token: token, expires_in: 3599, token_type: "Bearer" } }; })();
    return { ok: body.status === 200, status: body.status, json: async () => body.json, text: async () => JSON.stringify(body.json) };
  };
  return {
    fetch, renewals,
    accepts: (token: string) => !revoked && live.has(token),
    expire: () => live.clear(),
    revoke: () => { revoked = true; live.clear(); },
  };
}

async function world(): Promise<{ gm: ImapConfig; pair: GmailLikePair; stub: ReturnType<typeof googleStub>; dial: (now?: () => number) => ImapAdapter }> {
  const gm = greenmailConfig();
  const upstream = { host: gm.host, port: gm.port };
  const auth = gm.auth as { user: string; pass: string };
  // The account exists with one letter in its Inbox before the first sync.
  const c = new ImapFlow({ ...upstream, secure: false, auth, logger: false });
  await c.connect();
  await c.append("INBOX", eml({ from: "anna@x.example", subject: "welcome", messageId: `w-${randomUUID()}@x.example` }));
  await c.logout();
  const stub = googleStub();
  const pair = await startGmailLikePair({ upstream, auth, xoauth2: true, bearer: stub.accepts });
  opened.push(pair);
  let clock = 0;
  const google = new GoogleTokenProvider({
    resolveClient: () => ({ clientId: "client-1", clientSecret: "secret-1" }),
    keyProvider: keys, updateSecret: async () => undefined, fetch: stub.fetch, now: () => clock,
  });
  const source = oauthTokenProviders({ google });
  // The stored credential, as the connect writes it.
  const meta = { user: auth.user, authType: "oauth2", provider: "google", tenant: "" };
  const dial = (now?: () => number): ImapAdapter => {
    if (now) clock = now();
    const adapter = new ImapAdapter({
      ...gm, host: pair.imap.host, port: pair.imap.port,
      auth: buildImapAuth(meta, "RT-google-1", source.forMailbox("mbx-google", undefined)),
      smtp: { host: pair.smtp.host, port: pair.smtp.port, secure: false },
    });
    opened.push(adapter);
    return adapter;
  };
  return { gm, pair, stub, dial };
}

const inboxCursor = (): ImapCursor => ({ folders: { INBOX: { uidValidity: "0", uidNext: 0, highestModseq: "0", known: [] } } });

describe("a Gmail mailbox signed in with Google", () => {
  it("connects with a token from Google and its first sync reads the Inbox", async () => {
    const { stub, dial } = await world();
    const adapter = dial();
    await adapter.connect();
    const batch = await adapter.changesSince(inboxCursor());
    expect(batch.creates.map((c) => parseRef(c.locator.ref).uid)).toEqual([1]);
    expect(stub.renewals).toEqual(["RT-google-1"]);
  }, 30_000);

  it("a token past its life is renewed at Google before the next dial", async () => {
    const { stub, dial } = await world();
    await dial(() => 0).connect();
    // An hour later Google no longer takes the first token; the next dial must ask for a new one.
    stub.expire();
    const later = dial(() => 3_600_000);
    await later.connect();
    expect(stub.renewals).toHaveLength(2);
    await expect(later.listFolders()).resolves.toContain("INBOX");
  }, 30_000);

  it("the control: the server refuses a token Google did not issue, so the dials above prove the renewal", async () => {
    const { gm, pair } = await world();
    const adapter = new ImapAdapter({
      ...gm, host: pair.imap.host, port: pair.imap.port,
      auth: { user: gm.auth.user, fetchAccessToken: async () => "ya29.NEVER-ISSUED", provider: "google" },
    });
    opened.push(adapter);
    await expect(adapter.connect()).rejects.toBeTruthy();
  }, 30_000);

  it("a grant ended at Google is the sign-in-again verdict, not a refused password", async () => {
    const { stub, dial } = await world();
    stub.revoke();
    const err = await dial().connect().then(() => null, (e: unknown) => e);
    expect((err as { code?: unknown } | null)?.code).toBe("OAUTH_INVALID_GRANT");
  }, 30_000);

  it("sends over SMTP with the same token", async () => {
    const { gm, pair, dial } = await world();
    const adapter = dial();
    await adapter.connect();
    await adapter.send({ from: gm.auth.user, to: "someone@elsewhere.test", subject: "hi", text: "body", messageId: `<g-${randomUUID()}@trafficflow.test>` });
    expect(pair.submissions).toBe(1);
  }, 30_000);
});
