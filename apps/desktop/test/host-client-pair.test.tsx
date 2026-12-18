/** @vitest-environment jsdom */
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { NextIntlClientProvider } from "next-intl";

import messages from "../../webapp/messages/en.json";
import { BearerManager, OWED_SIGN_OUTS_STORAGE_KEY, REFRESH_STORAGE_KEY } from "../../paired-page/src/bearer.js";
import { PairScreen } from "../../paired-page/src/PairScreen.js";

/**
 * ═══ THE /pair FRAGMENT LANDING — the credential discipline, held behaviourally ═══════════════
 *
 * The QR sends a phone to `/pair#<raw-device-pair-token>`. Four claims carry the screen, and
 * every one is the flow-3 idiom re-proven on this page rather than assumed from the pattern:
 *
 *  · the token is read from the FRAGMENT and scrubbed from the address bar the moment it is held;
 *  · the ONLY request that ever carries it is the redeem's JSON body — no fetch URL contains it;
 *  · a `?token=` QUERY is refused outright (the scan-again screen), so the safe shape cannot
 *    regress by convenience;
 *  · the redeem declares `kind: "web"` — a browser saying what it is — and a success hands the
 *    pair to the manager and calls `onPaired`; the spent-token refusal gets this screen's own
 *    sentence (the remedy is one click on the computer in front of the person).
 */

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = React.createElement;
const act = (React as unknown as { act: (cb: () => Promise<void> | void) => Promise<void> }).act;

(window as unknown as { matchMedia: (q: string) => MediaQueryList }).matchMedia ??= ((query: string) =>
  ({
    matches: false, media: query, onchange: null,
    addListener() {}, removeListener() {},
    addEventListener() {}, removeEventListener() {},
    dispatchEvent() { return false; },
  })) as never;

interface Sent { url: string; body: Record<string, unknown> | null; named: string | null }
let sent: Sent[];
let answer: (url: string) => Response;

beforeEach(() => {
  sent = [];
  answer = () => new Response(JSON.stringify({ tokens: { accessToken: "a1", refreshToken: "r1" } }), {
    status: 200, headers: { "content-type": "application/json" },
  });
  (globalThis as { fetch: typeof fetch }).fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
    sent.push({
      url: String(url),
      body: typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null,
      named: new Headers(init?.headers).get("x-ohmail-client"),
    });
    return answer(String(url));
  }) as typeof fetch;
  window.localStorage.clear();
});

let hostEl: HTMLDivElement;
let root: Root;

afterEach(async () => {
  await act(async () => root.unmount());
  hostEl.remove();
  window.history.replaceState(null, "", "/");
});

async function mount(props: { ended?: "revoked" | null; onPaired?: () => void; strict?: boolean } = {}): Promise<BearerManager> {
  const bearer = new BearerManager({ storage: window.localStorage });
  hostEl = document.createElement("div");
  document.body.append(hostEl);
  root = createRoot(hostEl);
  const screen = h(NextIntlClientProvider, { locale: "en", messages: messages as never },
    h(PairScreen, { bearer, readsCode: true, ended: props.ended ?? null, onPaired: props.onPaired ?? (() => undefined) }));
  await act(async () => {
    root.render(props.strict ? h(React.StrictMode, null, screen) : screen);
  });
  // Let the mount effect's redeem settle.
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  return bearer;
}

const TOKEN = "dpt_9f3aa77e51c04c7bb2f1d0e6a8b4c2d1";

describe("the fragment discipline", () => {
  it("reads #token once, scrubs the bar, redeems kind web in the BODY, adopts and reports paired", async () => {
    window.history.replaceState(null, "", `/pair#${TOKEN}`);
    let pairedCalls = 0;
    const bearer = await mount({ onPaired: () => pairedCalls++ });

    // Scrubbed: the credential is out of the visible URL and out of an abandoned tab's bar.
    expect(window.location.hash).toBe("");
    expect(window.location.href).not.toContain(TOKEN);

    // One request, to the redeem, with the token in the JSON body and NOWHERE in a URL.
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe("/pair/redeem");
    // The redeem is a bare fetch, before any session: it names the page itself.
    expect(sent[0]!.named).toBe("paired-page/dev");
    expect(sent[0]!.body).toEqual({ grant: "device-pair", token: TOKEN, kind: "web" });
    for (const s of sent) expect(s.url).not.toContain(TOKEN);

    expect(bearer.paired()).toBe(true);
    expect(window.localStorage.getItem(REFRESH_STORAGE_KEY)).toBe("r1");
    expect(pairedCalls).toBe(1);
  });

  it("no fragment is the scan-the-QR landing, and nothing is redeemed", async () => {
    window.history.replaceState(null, "", "/pair");
    const bearer = await mount();
    expect(sent).toHaveLength(0);
    expect(bearer.paired()).toBe(false);
    expect(hostEl.textContent).toContain("Scan the code on your computer");
  });

  it("a token moved into the QUERY is refused — the query is never read, never redeemed", async () => {
    window.history.replaceState(null, "", `/pair?token=${TOKEN}`);
    await mount();
    expect(sent).toHaveLength(0);
    expect(hostEl.textContent).toContain("Scan the code on your computer");
  });

  it("STRICT MODE's effect replay redeems ONCE — the token is single-use and the entry mounts under StrictMode", async () => {
    // The review finding: the replayed mount effect started a SECOND redeem with the same
    // single-use token — the first request consumed it and had its answer discarded as
    // "cancelled", the second answered pairing_invalid, and a valid scan failed. The redeem
    // promise has to survive the replay the way the fragment ref does.
    window.history.replaceState(null, "", `/pair#${TOKEN}`);
    let pairedCalls = 0;
    const bearer = await mount({ strict: true, onPaired: () => pairedCalls++ });
    expect(sent).toHaveLength(1);
    expect(bearer.paired()).toBe(true);
    expect(pairedCalls).toBe(1);
  });

  it("a dead session lands here with the pairing-ended sentence", async () => {
    window.history.replaceState(null, "", "/pair");
    await mount({ ended: "revoked" });
    expect(hostEl.textContent).toContain("Scan a new code on your computer to pair again.");
  });
});

describe("refusals", () => {
  it("a spent or expired token gets THIS screen's sentence; onPaired never fires", async () => {
    window.history.replaceState(null, "", `/pair#${TOKEN}`);
    answer = () => new Response(
      JSON.stringify({ error: { code: "pairing_invalid", message: "unknown, expired, spent or revoked" } }),
      { status: 400, headers: { "content-type": "application/json" } },
    );
    let pairedCalls = 0;
    const bearer = await mount({ onPaired: () => pairedCalls++ });
    expect(pairedCalls).toBe(0);
    expect(bearer.paired()).toBe(false);
    expect(hostEl.textContent).toContain("Scan a fresh single-use code from ohmail on your computer.");
  });

  it("every other refusal shows the server's own sentence verbatim", async () => {
    window.history.replaceState(null, "", `/pair#${TOKEN}`);
    answer = () => new Response(
      JSON.stringify({ error: { code: "host_busy", message: "too many concurrent requests on this door; retry shortly" } }),
      { status: 503, headers: { "content-type": "application/json" } },
    );
    await mount();
    expect(hostEl.textContent).toContain("too many concurrent requests on this door");
  });
});

/**
 * A RE-PAIR NAMES THE FAMILY THIS BROWSER HELD (`previousSession`), so the computer ends it with the
 * mint: the held refresh token's digest, else the newest sign-out still owed, which is sent beside it.
 */
describe("a re-pair names the family this browser held", () => {
  const digest = (t: string): string => createHash("sha256").update(t, "utf8").digest("base64url");
  const tokens = (): Response => new Response(JSON.stringify({ tokens: { accessToken: "a2", refreshToken: "r2" } }), {
    status: 200, headers: { "content-type": "application/json" },
  });

  it("a browser still paired names its refresh token's family", async () => {
    window.localStorage.setItem(REFRESH_STORAGE_KEY, "r-held");
    window.history.replaceState(null, "", `/pair#${TOKEN}`);
    const bearer = await mount();
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(sent.find((s) => s.url === "/pair/redeem")!.body)
      .toEqual({ grant: "device-pair", token: TOKEN, kind: "web", previousSession: digest("r-held") });
    expect(bearer.paired()).toBe(true);
    expect(window.localStorage.getItem(REFRESH_STORAGE_KEY)).toBe("r1");
  });

  it("a browser whose sign-out is still owed names that family and sends the sign-out beside the redeem", async () => {
    window.localStorage.setItem(OWED_SIGN_OUTS_STORAGE_KEY, JSON.stringify([{ token: "r-owed", at: Date.now() }]));
    answer = (url) => (url === "/auth/refresh/logout" ? new Response(null, { status: 503 }) : tokens());
    window.history.replaceState(null, "", `/pair#${TOKEN}`);
    await mount();
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(sent.find((s) => s.url === "/pair/redeem")!.body).toMatchObject({ previousSession: digest("r-owed") });
    expect(sent.filter((s) => s.url === "/auth/refresh/logout").map((s) => s.body)).toContainEqual({ refreshToken: "r-owed" });
    expect(sent.some((s) => s.url === "/auth/refresh"), "an owed sign-out was presented for a renewal").toBe(false);
  });
});
