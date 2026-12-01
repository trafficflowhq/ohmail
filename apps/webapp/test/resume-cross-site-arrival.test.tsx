/** @vitest-environment jsdom */
/**
 * A SESSION RENEWED ON THE SPLASH GOES BACK TO THE EDGE WITH ITS JAR, ALSO AFTER A CROSS-SITE ARRIVAL. Measured on
 * ohmail.app in Firefox: a Google sign-in for a mailbox came back to `/` (Google, then the API's callback, then the
 * app: a cross-site chain, so the `SameSite=Strict` session cookie was withheld), the edge chose this splash, the
 * splash renewed the session and reloaded, and Firefox sent the reload as the same cross-site navigation, the cookie
 * withheld again. Four reloads later the page said "ohmail could not be reached"; the sign-in's code was never spent
 * and no mailbox was connected. A reload repeats the navigation it reloads; a navigation this page starts is its own.
 * The edge was sent no `tf_owner` (`initialOwner` null) while the jar holds one: that is the withheld jar.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { NextIntlClientProvider } from "next-intl";
import messages from "../messages/en.json";

(globalThis as unknown as { React: unknown }).React = React;
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = React.createElement;
const act = (React as unknown as { act: (cb: () => Promise<void> | void) => Promise<void> }).act;
process.env.NEXT_PUBLIC_API_BASE = "/api";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }) }));

const R = messages.resume;
/** What a provider's sign-in leaves in the address: the bounce's query and the pane's fragment. */
const RETURN_SEARCH = "?settings=mailboxes&oauth=pending&state=STATE-1&code=CODE-1&provider=google";
const RETURN_HASH = "#/settings/mailboxes";

const noContent = (): Response => new Response(null, { status: 204 });
const json = (body: unknown, status: number): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

let asked: string[] = [];
let reloads = 0;
let replaced: string[] = [];
let priorFetch: typeof globalThis.fetch;
let root: Root | null = null;
let host: HTMLDivElement | null = null;

const setOwner = (raw: string | null): void => {
  document.cookie = raw === null ? "tf_owner=; Path=/; Max-Age=0" : `tf_owner=${raw}; Path=/`;
};

function landAt(search: string, hash: string): void {
  Object.defineProperty(window, "location", {
    configurable: true,
    value: {
      href: `http://localhost/${search}${hash}`, origin: "http://localhost", protocol: "http:", pathname: "/", search, hash,
      reload: () => { reloads += 1; },
      replace: (u: string) => { replaced.push(u); },
      assign: () => {},
    },
  });
}

beforeEach(async () => {
  (await import("@ohmail/app-logic/session/session-truth")).resetSessionTruthForTests();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(new Date("2026-12-01T16:15:47.000Z"));
  vi.spyOn(Math, "random").mockReturnValue(1);
  asked = [];
  reloads = 0;
  replaced = [];
  sessionStorage.clear();
  localStorage.clear();
  landAt(RETURN_SEARCH, RETURN_HASH);
  priorFetch = globalThis.fetch;
  globalThis.fetch = vi.fn(async (input: unknown) => {
    const url = String(input);
    asked.push(url);
    if (url.endsWith("/auth/refresh")) return noContent();
    return json({}, 200);
  }) as unknown as typeof globalThis.fetch;
});

afterEach(async () => {
  await unmount();
  globalThis.fetch = priorFetch;
  setOwner(null);
  sessionStorage.clear();
  localStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function unmount(): Promise<void> {
  if (root) await act(async () => { root!.unmount(); });
  host?.remove();
  root = null;
  host = null;
}

async function flush(): Promise<void> {
  await act(async () => {
    await vi.dynamicImportSettled();
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
  });
}

async function tick(ms: number): Promise<void> {
  for (let left = ms; left > 0; left -= 250) {
    await act(async () => { await vi.advanceTimersByTimeAsync(Math.min(250, left)); });
    await flush();
  }
}

/** The splash as `resume/page.tsx` renders it: `initialOwner` is the RAW cookie the edge was sent. */
async function mountSplash(initialOwner: string | null): Promise<HTMLElement> {
  const { ResumeRoute } = await import("../app/(product)/resume/ResumeRoute.js");
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(h(NextIntlClientProvider, {
      locale: "en", messages, timeZone: "UTC", children: h(ResumeRoute, { initialOwner }),
    }));
  });
  await flush();
  return host;
}

const refreshes = (): number => asked.filter((u) => u.endsWith("/auth/refresh")).length;
/** The edge's own way back to `/`, with everything the address held. */
const OWN_NAVIGATION = `/resume${RETURN_SEARCH}${RETURN_HASH}`;

describe("a provider's sign-in comes back cross-site: the edge was sent no jar, the jar is there", () => {
  it("THE RETURN FROM GOOGLE — the renewed session goes back to the edge by this page's own navigation, never a reload", async () => {
    setOwner("acct_A");
    await mountSplash(null);
    await tick(1_000);
    expect(refreshes(), "the session was not renewed exactly once").toBe(1);
    expect(reloads, "a reload repeats the cross-site navigation: Firefox withholds the session cookie again").toBe(0);
    expect(replaced, "the page did not navigate itself back to the edge with the whole address").toEqual([OWN_NAVIGATION]);
  });

  it("THE EDGE ANSWERS THE SPLASH AGAIN — each later pass is this page's own navigation too, and the ladder still ends", async () => {
    setOwner("acct_A");
    for (let pass = 1; pass <= 8; pass += 1) {
      await mountSplash(null);
      await tick(3_000);
      await unmount();
    }
    const card = await mountSplash(null);
    await tick(3_000);
    expect(reloads, "a pass of the ladder reloaded").toBe(0);
    expect(refreshes(), "the ladder spent a second rotation on a jar it had just renewed").toBe(1);
    expect(replaced.length, "the ladder never ended").toBeLessThanOrEqual(4);
    expect(new Set(replaced)).toEqual(new Set([OWN_NAVIGATION]));
    expect(card.textContent ?? "").toContain(R.busyTitle);
  });

  it("an address with nothing in it goes back the same way", async () => {
    landAt("", "");
    setOwner("acct_A");
    await mountSplash(null);
    await tick(1_000);
    expect(reloads).toBe(0);
    expect(replaced).toEqual(["/resume"]);
  });
});

describe("the edge was sent the jar: the splash reloads, as it always has", () => {
  it("a lapsed session on a same-site visit: one renewal, one reload, no navigation of its own", async () => {
    setOwner("acct_A");
    await mountSplash("acct_A");
    await tick(1_000);
    expect(refreshes()).toBe(1);
    expect(reloads).toBe(1);
    expect(replaced).toEqual([]);
  });

  it("no jar on either side (a session with no owner marker yet): the reload stands", async () => {
    setOwner(null);
    await mountSplash(null);
    await tick(1_000);
    expect(reloads).toBe(1);
    expect(replaced).toEqual([]);
  });
});
