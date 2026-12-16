import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { middleware } from "../middleware";

/**
 * THE DOCUMENT A PROVIDER'S SIGN-IN RETURNS TO SENDS NO REFERRER. The return comes back to `/` with a single-use
 * code and state in its query. The page's script takes them out of the address before its first request, but the
 * document's own requests come before any script, and under the default policy they would carry the whole address
 * to this origin's API. So that document is answered `Referrer-Policy: no-referrer`.
 */
const ORIGIN = "https://ohmail.app";
const answer = async (path: string, cookie?: string): Promise<Response> =>
  middleware(new NextRequest(new Request(`${ORIGIN}${path}`, cookie ? { headers: { cookie } } : {})));
const policy = async (path: string, cookie?: string): Promise<string | null> =>
  (await answer(path, cookie)).headers.get("referrer-policy");

describe("the sign-in return's document", () => {
  it.each([
    "/?oauth=pending&state=a-state&code=a-code",
    "/?oauth=error&reason=consent_declined",
    "/?settings=mailboxes&oauth=pending&state=a-state&code=a-code",
  ])("is answered with no referrer: %s", async (path) => {
    expect(await policy(path)).toBe("no-referrer");
    expect(await policy(path, "__Host-tf_owner=acct-1")).toBe("no-referrer");
  });

  it("keeps a sign-in return out of caches even on a first visit", async () => {
    const response = await answer("/?oauth=pending");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect((await answer("/")).headers.get("cache-control") ?? "").not.toContain("no-store");
  });

  it("no other document at the root is touched: the policy there stays the app's own", async () => {
    const plain = await policy("/");
    expect(plain).not.toBe("no-referrer");
    expect(await policy("/?settings=mailboxes")).toBe(plain);
    expect(await policy("/?demo=1")).toBe(await policy("/?demo=1&x=1"));
  });
});

/**
 * THE SPLASH'S WAY BACK TO THE ROOT. After a cross-site arrival the resume splash navigates to `/resume`, which the
 * edge redirects to `/` with the query kept: a navigation the page starts carries the `SameSite=Strict` jar that a
 * reload in Firefox withholds again. A sign-in's single-use code rides that redirect, so it is never stored.
 */
describe("the internal route's redirect to the root", () => {
  const RETURN = "?settings=mailboxes&oauth=pending&state=a-state&code=a-code&provider=google";

  it("keeps the whole query of a sign-in's return, and is neither stored nor a referrer", async () => {
    const res = await answer(`/resume${RETURN}`, "__Host-tf_resume=marker");
    expect(res.status).toBe(308);
    const to = new URL(res.headers.get("location")!);
    expect(`${to.origin}${to.pathname}${to.search}`).toBe(`${ORIGIN}/${RETURN}`);
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
  });

  it("without a sign-in's return it is the plain redirect it was", async () => {
    const res = await answer("/resume?settings=mailboxes");
    expect(res.status).toBe(308);
    expect(new URL(res.headers.get("location")!).search).toBe("?settings=mailboxes");
    expect(res.headers.get("cache-control") ?? "").not.toContain("no-store");
  });
});
