import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveSurface } from "../app/session-gate.js";

/**
 * A BROWSER THAT WAS SIGNED IN AND CAN NO LONGER GET BACK IN REACHES THE SIGN-IN SCREEN, NEVER A LOOP.
 *
 * Measured on ohmail.app: a signed-out browser still held `tf_owner` (the readable account marker)
 * but no access cookie and no resume marker. The gate answered `/` with the landing, as for a stranger. The
 * landing reads `tf_owner` too, so its button said "Open ohmail" and linked to `/`, which answered the landing
 * again: every press reloaded the same page (the request log shows `GET /` once a second), and "Sign in" was
 * not on the page at all, at any width. The way out was to type `/login` by hand.
 *
 * A jar that names an account and cannot resume is answered `door` (the sign-in page), and the edge expires
 * the marker on that answer, so the next `/` is a plain landing that offers "Sign in".
 */

const API = "https://api.ohmail.app";
/** Shaped like a token the API issues (43 base64url characters), so the gate takes it seriously. */
const ISSUED = "lapsed-session-fixture-token-".padEnd(43, "x");

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** A `fetch` that must never be called. */
const noNetwork: typeof fetch = (() => {
  throw new Error("network request made where the design promises none");
}) as unknown as typeof fetch;
const answers = (res: () => Response): typeof fetch => (async () => res()) as unknown as typeof fetch;
const coded401 = answers(() => json({ error: { code: "session_expired", message: "expired" } }, 401));
const uncoded401 = answers(() => new Response("Unauthorized", { status: 401 }));
const fullSession = answers(() => json({ user: { userId: "u-1", accountId: "acct-1" }, scope: "full" }));
const down = (() => Promise.reject(new TypeError("fetch failed"))) as unknown as typeof fetch;

const gate = (input: { token?: string | null; resume?: boolean; account?: boolean; api?: string | null; fetchImpl?: typeof fetch }) =>
  resolveSurface({
    sessionToken: input.token ?? null,
    resumeMarker: input.resume ?? false,
    accountMarker: input.account ?? false,
    search: "",
    apiOrigin: input.api === undefined ? API : input.api,
    fetchImpl: input.fetchImpl ?? noNetwork,
  });

describe("the gate and a jar that names an account but holds no way back in", () => {
  it("the marker alone: the sign-in page, nothing fetched", async () => {
    await expect(gate({ account: true })).resolves.toBe("door");
  });

  it("the marker and a value no server issued: the sign-in page, nothing fetched", async () => {
    await expect(gate({ account: true, token: "not a token" })).resolves.toBe("door");
  });

  it("the marker and an access token the API refuses by name, no resume marker: the sign-in page", async () => {
    await expect(gate({ account: true, token: ISSUED, fetchImpl: coded401 })).resolves.toBe("door");
  });

  it("THE CONTROL — a stranger with no cookie at all: the landing", async () => {
    await expect(gate({})).resolves.toBe("marketing");
    await expect(gate({ token: ISSUED, fetchImpl: coded401 }), "a refused token without the marker").resolves.toBe("marketing");
  });

  it("THE CONTROL — the marker beside the resume marker: the resume splash, as before", async () => {
    await expect(gate({ account: true, resume: true })).resolves.toBe("resume");
  });

  it("THE CONTROL — the marker beside a live session: the app", async () => {
    await expect(gate({ account: true, token: ISSUED, fetchImpl: fullSession })).resolves.toEqual("app");
  });

  it("an answer that says nothing about the session keeps today's landing (no redirect a live session could loop on)", async () => {
    await expect(gate({ account: true, token: ISSUED, fetchImpl: uncoded401 }), "an uncoded 401").resolves.toBe("marketing");
    await expect(gate({ account: true, token: ISSUED, fetchImpl: down }), "the API unreachable").resolves.toBe("marketing");
  });

  it("no API armed: the landing, as for every cookie on such a deployment", async () => {
    await expect(gate({ account: true, api: null })).resolves.toBe("marketing");
  });
});

/* ── the real middleware ───────────────────────────────────────────────────────────────────── */

const KEYS = ["NEXT_PUBLIC_OHMAIL_FLAVOR", "OHMAIL_INTERNAL_API_ORIGIN", "TF_API_ORIGIN", "LANDING_ZONE_ORIGIN", "LANDING_ZONE_BYPASS"] as const;
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));

afterEach(() => {
  for (const k of KEYS) {
    const v = saved[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  vi.resetModules();
  vi.unstubAllGlobals();
});

/** The managed middleware answering `GET /` for `cookie`; the API refuses every token by name. */
async function front(cookie: string, path = "/") {
  for (const k of KEYS) delete process.env[k];
  process.env.TF_API_ORIGIN = API;
  vi.resetModules();
  const asked: string[] = [];
  vi.stubGlobal("fetch", (async (input: unknown) => {
    asked.push(String(input));
    return json({ error: { code: "session_expired", message: "expired" } }, 401);
  }) as unknown as typeof fetch);
  const { middleware } = await import("../middleware.js");
  const { NextRequest } = await import("next/server");
  const res = (await middleware(new NextRequest(new Request(`https://ohmail.app${path}`, cookie ? { headers: { cookie } } : {})))) as unknown as Response;
  return { res, asked };
}

const ownerLines = (res: Response): string[] => res.headers.getSetCookie().filter((l) => /^(?:__Host-)?tf_owner=/.test(l));
const EXPIRED = [
  "__Host-tf_owner=; Path=/; Max-Age=0; SameSite=Strict; Secure",
  "tf_owner=; Path=/; Max-Age=0; SameSite=Strict; Secure",
];

describe("ohmail.app/ for a browser whose sign-in is gone", () => {
  for (const [jar, cookie] of [
    ["the account marker alone (the jar measured on 16 Dec)", "__Host-tf_owner=acct-1; __Host-tf_family=fam-1"],
    ["the marker and a refused access cookie", `__Host-tf_owner=acct-1; __Host-tf_session=${ISSUED}`],
    // 17 Dec, after 2.1.28: the landing reads both spellings, the gate read only `__Host-`. A browser signed in
    // before the 12 Dec upgrade holds the old name alone (a renewal never rewrites the marker), so it still looped.
    ["the PRE-UPGRADE marker alone (tf_owner, no __Host- prefix)", "tf_owner=acct-1"],
    ["the pre-upgrade marker and a refused access cookie", `tf_owner=acct-1; __Host-tf_session=${ISSUED}`],
    ["both spellings", "tf_owner=acct-1; __Host-tf_owner=acct-1"],
  ] as const) {
    it(`${jar}: 307 to the sign-in page, private, and the stale marker expired`, async () => {
      const { res } = await front(cookie);
      expect(res.status, "the landing was served to a browser whose only button leads back to it").toBe(307);
      expect(new URL(res.headers.get("location")!).pathname).toBe("/login");
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      expect(ownerLines(res), "the marker stayed, so the landing keeps saying \"Open ohmail\"").toEqual(EXPIRED);
    });
  }

  it("the visit after: the marker gone, a plain landing (no redirect for the marker's ninety days)", async () => {
    const { res, asked } = await front("__Host-tf_family=fam-1");
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
    expect(asked).toEqual([]);
  });

  it("the sign-in page itself is served, never sent back to the landing", async () => {
    const { res } = await front("__Host-tf_owner=acct-1", "/login");
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
  });

  it("THE CONTROL — the marker beside the resume marker is resumed, and keeps its marker", async () => {
    const { res, asked } = await front("__Host-tf_owner=acct-1; __Host-tf_resume=1");
    expect(new URL(res.headers.get("x-middleware-rewrite")!).pathname).toBe("/resume");
    expect(ownerLines(res)).toEqual([]);
    expect(asked).toEqual([]);
  });

  it("THE CONTROL — the pre-upgrade marker beside the resume marker is resumed, and keeps its marker", async () => {
    const { res, asked } = await front("tf_owner=acct-1; __Host-tf_resume=1");
    expect(new URL(res.headers.get("x-middleware-rewrite")!).pathname).toBe("/resume");
    expect(ownerLines(res)).toEqual([]);
    expect(asked).toEqual([]);
  });

  it("THE CONTROL — a pre-upgrade marker that is not an account (the pending word, a malformed value): the landing", async () => {
    for (const cookie of ["tf_owner=signed_out_pending", `tf_owner=${"a".repeat(129)}`]) {
      const { res } = await front(cookie);
      expect(res.status, cookie).toBe(200);
      expect(res.headers.get("location"), cookie).toBeNull();
    }
  });

  it("THE CONTROL — a stranger: the landing, no cookie written", async () => {
    const { res } = await front("");
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  it("THE CONTROL — a pending sign-out is still finished at the sign-in page and keeps its word", async () => {
    const { res } = await front("__Host-tf_resume=1; __Host-tf_owner=signed_out_pending");
    expect(res.status).toBe(307);
    expect(ownerLines(res)).toEqual(["__Host-tf_owner=signed_out_pending; Path=/; Max-Age=7776000; SameSite=Strict; Secure"]);
  });
});
