/** @vitest-environment jsdom */
/** @vitest-environment-options {"url":"https://localhost/"} */
/**
 * THE RESUME LANE AT THE TWO API DOORS: a read the lane held never leaves on another account's
 * jar (#9), whichever door it came through; and every browser request in the web app is a lane
 * door or is named here as exempt, with the reason.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

process.env.NEXT_PUBLIC_API_BASE = "/api";

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

let sent: string[] = [];
let holdLead: (() => void) | null = null;

async function load() {
  vi.resetModules();
  const truth = await import("@ohmail/app-logic/session/session-truth");
  const client = await import("../app/api-client");
  await import("../app/session-refresh");
  client.bindApiOwner("acct_A");
  return { truth, client };
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(new Date("2026-10-20T08:00:00.000Z"));
  sent = [];
  holdLead = null;
  document.cookie = "__Host-tf_owner=acct_A; Path=/; Secure";
  document.cookie = "__Host-tf_csrf=c0; Path=/; Secure";
  window.localStorage.clear();
  // A fresh session: no renewal is due, so nothing but the lane holds a request here.
  window.localStorage.setItem("ohmail.session.mintedAt", String(Date.now()));
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
  let chain: Promise<unknown> = Promise.resolve();
  Object.defineProperty(globalThis.navigator, "locks", {
    configurable: true,
    value: {
      request: (_n: string, _o: unknown, cb: () => Promise<unknown>) => {
        const run = chain.then(() => cb());
        chain = run.then(() => undefined, () => undefined);
        return run;
      },
    },
  });
  globalThis.fetch = vi.fn(async (input: unknown) => {
    const url = String(input);
    sent.push(url);
    // The first read leads a cold lane; it answers when the case says so.
    if (url === "/api/mailboxes") return new Promise<Response>((r) => { holdLead = () => r(json(200, { items: [] })); });
    return json(200, {});
  }) as unknown as typeof fetch;
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(async () => {
  const { resetSessionTruthForTests } = await import("@ohmail/app-logic/session/session-truth");
  resetSessionTruthForTests();
  Reflect.deleteProperty(globalThis.navigator as unknown as Record<string, unknown>, "locks");
  Reflect.deleteProperty(document as unknown as Record<string, unknown>, "visibilityState");
  document.cookie = "__Host-tf_owner=; Path=/; Secure; Max-Age=0";
  document.cookie = "__Host-tf_csrf=; Path=/; Secure; Max-Age=0";
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function checkSearchBodies({ truth, client }: Awaited<ReturnType<typeof load>>) {
  const requests: { path: string; init?: RequestInit }[] = [];
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    requests.push({ path, init });
    return json(200, {});
  });
  try {
    await truth.sessionFetch("/api/search?q=invoice&parts=page", { priority: "high" });
    await truth.sessionFetch("/api/trash/window/search?q=invoice", { priority: "high" });
    await client.screener.junkSearch("invoice");
    expect(requests.map(r => r.path)).toEqual(["/api/search", "/api/trash/window/search", "/api/screener/junk/search"]);
    for (const { init } of requests) {
      expect(init?.method).toBe("POST");
      expect(new Headers(init?.headers).has("x-csrf-token")).toBe(true);
      expect(JSON.parse(String(init?.body)).query).toContain("q=invoice");
    }
  } finally {
    vi.unstubAllGlobals();
  }
}

describe("#9: a read held in the lane while another tab signs in as somebody else never leaves", () => {
  it("through `api()` and through the engine's transport", async () => {
    const { truth, client } = await load();
    const lead = client.api("/mailboxes");
    await flush();
    expect(sent, "the premise: the cold lane's first read leads").toEqual(["/api/mailboxes"]);
    const read = client.api("/consent").then(() => "answered", (e: unknown) => e);
    const page = truth.sessionFetch("/api/messages/m1/body");
    await flush();
    expect(sent, "the premise: both reads wait in the lane").toEqual(["/api/mailboxes"]);
    // Another tab signs in to B while they wait.
    document.cookie = "__Host-tf_owner=acct_B; Path=/; Secure";
    holdLead!();
    await flush();
    await lead.catch(() => undefined);
    const [readOut, pageOut] = await Promise.all([read, page]);
    expect(sent, "a held read left on another account's jar").toEqual(["/api/mailboxes"]);
    expect(readOut).toMatchObject({ code: "owner_mismatch" });
    expect(pageOut.status).not.toBe(200);
  });

  it("CONTROL — the same reads, the jar unchanged: both leave once the lead answers", async () => {
    const { truth, client } = await load();
    const lead = client.api("/mailboxes");
    await flush();
    const read = client.api("/consent");
    const page = truth.sessionFetch("/api/messages/m1/body");
    await flush();
    expect(sent).toEqual(["/api/mailboxes"]);
    holdLead!();
    await lead;
    await read;
    expect((await page).status).toBe(200);
    expect(sent.sort()).toEqual(["/api/consent", "/api/mailboxes", "/api/messages/m1/body"]);
  });
});

describe("a read the person asked for is not held by a full window", () => {
  /** A cold lead, answered; then three background reads that hang fill the slots they may take. */
  async function fullWindow() {
    const loaded = await load();
    const lead = loaded.client.api("/mailboxes");
    await flush();
    holdLead!();
    await lead;
    for (const n of [1, 2, 3, 4]) void loaded.client.api(`/hold/${n}`).catch(() => undefined);
    await flush();
    expect(sent, "the premise: three background reads in flight, the fourth held")
      .toEqual(["/api/mailboxes", "/api/hold/1", "/api/hold/2", "/api/hold/3"]);
    // The kept slot goes to the session read, so every slot is taken.
    void loaded.client.api("/auth/session", { ceremony: true }).catch(() => undefined);
    await flush();
    expect(sent.at(-1)).toBe("/api/auth/session");
    return loaded;
  }

  beforeEach(() => {
    const base = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("/api/hold/") || url === "/api/auth/session") {
        sent.push(url);
        return new Promise<Response>(() => {});
      }
      return base(input as RequestInfo, init);
    }) as unknown as typeof fetch;
  });

  it("through the engine's transport: a read marked high priority (an open, an attachment, a search)", async () => {
    const { truth } = await fullWindow();
    void truth.sessionFetch("/api/messages/m1/body", { priority: "high" });
    await flush();
    expect(sent.at(-1)).toBe("/api/messages/m1/body");
  });

  it("through `api()`: a search of Junk and the settings export", async () => {
    const loaded = await fullWindow();
    const { client } = loaded;
    void client.screener.junkSearch("invoice");
    void client.account.exportSettings();
    await flush();
    expect(sent.slice(-2)).toEqual(["/api/screener/junk/search", "/api/account/export"]);
    await checkSearchBodies(loaded);
  });

  it("CONTROL — the same reads unmarked wait for a slot", async () => {
    const { truth, client } = await fullWindow();
    const before = sent.length;
    void truth.sessionFetch("/api/messages/m1/body");
    void client.api("/consent");
    await flush();
    expect(sent.length).toBe(before);
  });
});

/**
 * THE CENSUS. Every place browser code in `apps/webapp/app` starts a request or a stream, by file
 * and count. A new one fails here until it is a lane door or named exempt with its reason.
 */
const DOORS: Record<string, { count: number; why: string }> = {
  "bootstrap-script.ts": { count: 1, why: "One nonce-bound, advertised start before hydration. The session transport adopts its response only for the same account and family." },
  "api-client.ts": { count: 3, why: "the two lane doors: `api()`'s attempt and the transport's first send; the transport's retry after a renewal is not admitted again" },
  "session-refresh.ts": { count: 2, why: "exempt: the renewal writes the session cookies, so it never waits; its answer is reported (`noteAnswer`). And the cache purge after a refusal, a confirmed sign-out or an erase (`purgeSiteCache`): it reads no session, and nothing waits for it" },
  "app-logic/session/session-truth.ts": { count: 1, why: "exempt: the fallback when no transport is registered (no `api-client` loaded, the desktop)" },
  "shell/engine-config.ts": { count: 1, why: "exempt: the wake stream; on a return the scheduler dials it after the delta's lead (`afterLead`)" },
  "app-logic/doors/build-watch.ts": { count: 1, why: "exempt: `/version` is the web host's own, off the API base" },
  "build-replaced.ts": { count: 1, why: "exempt: a HEAD on the web host's own build chunk (/_next/static/, same origin, off the API base) to tell a replaced build from a dropped connection; it reads no session and nothing waits for it beyond its 5 s timeout" },
  "shell-cache.ts": { count: 1, why: "exempt: once the asset worker claims a page it did not control, the build's own scripts already loaded (/_next/static/, same origin, off the API base) are asked again so the worker's cache holds them; only while the shell cache is enabled, it reads no session and nothing waits for it" },
  "settings-handoff-client.ts": { count: 1, why: "exempt: the Settings handoff's check of its short-lived reference (GET /api/auth/session?settingsHandoff=…, same origin): read only, it sets no cookie and never renews a session. The handoff page asks it before Settings mounts, and the sign-in page carrying the reference asks it on load and after a sign-in; a sign-in submit hears it only within its own bound" },
  "session-gate.ts": { count: 1, why: "exempt: server side (the sign-in gate's route)" },
  "(product)/approve/page.tsx": { count: 1, why: "exempt: the server reads the approval launch before rendering the page" },
  "manage-handoff.ts": { count: 1, why: "exempt: server side (the manage route's handoff)" },
};

const APP = join(__dirname, "../app");
/** The behaviour moved out of the shell is browser code of the web app still: read with it, keyed `app-logic/…`. */
const APP_LOGIC = join(__dirname, "../../../packages/app-logic/src");
const LETTER_BODY = join(__dirname, "../../../packages/letter-body/src");
const REQUEST = /(?<![\w.$])fetch\s*\(|\?\?\s*fetch\b|\?\s*fetch\s*:|globalThis\.fetch\s*\(|window\.fetch\s*\(|new\s+EventSource\s*\(|new\s+XMLHttpRequest\s*\(|new\s+WebSocket\s*\(|sendBeacon\s*\(/g;

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...sources(p));
    else if (/\.(ts|tsx)$/.test(name) && !name.endsWith(".d.ts")) out.push(p);
  }
  return out;
}

const code = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

describe("the lane census", () => {
  it("every browser request in the web app is a lane door or named exempt", () => {
    const found: Record<string, number> = {};
    for (const [root, prefix] of [[APP, ""], [APP_LOGIC, "app-logic/"], [LETTER_BODY, "letter-body/"]] as const) for (const file of sources(root)) {
      const n = (code(readFileSync(file, "utf8")).match(REQUEST) ?? []).length;
      if (n > 0) found[prefix + relative(root, file).split("\\").join("/")] = n;
    }
    expect(found).toEqual(Object.fromEntries(Object.entries(DOORS).map(([f, d]) => [f, d.count])));
    const approvalPage = readFileSync(join(APP, "(product)/approve/page.tsx"), "utf8");
    expect(approvalPage).toMatch(/from "next\/headers"/);
    expect(approvalPage).not.toMatch(/^[\s]*["']use client["'];/m);
  });

  it("CONTROL — the scan finds a request it was not told about", () => {
    const planted = "const r = await fetch(`/api/x`); const s = new EventSource('/e');";
    expect((code(planted).match(REQUEST) ?? []).length).toBe(2);
  });
});

describe("the signed-in first answer", () => {
  beforeEach(() => { sessionStorage.clear(); });
  afterEach(() => { vi.unstubAllGlobals(); sessionStorage.clear(); });
  function response(owner = "acct_A", header = "acct_A") {
    const res = json(200, {
      v: 1, seq: "7", session: { scope: "full", user: { accountId: owner, userId: "person", email: "fixture", displayName: "Fixture" } },
      hello: { product: "ohmail", flavor: "managed", needsSetup: false, features: { accountHeader: true, bootstrap: 1 } },
      access: { metered: false }, failed: ["consent"], rev: { mailboxes: "7", consent: "7", settings: "7" },
      mail: { mirror: { mode: "snapshot", page: { asOfSeq: 7, changes: [], window: {}, nextCursor: null } } },
    });
    if (header) res.headers.set("x-ohmail-account", header);
    return res;
  }
  async function boot(advertise = true) {
    await load();
    const start = await import("../app/bootstrap-answer");
    const { readOwner } = await import("@ohmail/app-logic/storage/owner-cookie");
    if (advertise) start.noteBootstrap("acct_A", true);
    start.beginBootstrap("acct_A", readOwner);
    return start;
  }
  it.each([["future", undefined], ["message", 1]])("refuses a different page request for %s", async (kind, limit) => {
    vi.stubGlobal("fetch", vi.fn(async () => response()));
    const start = await boot();
    expect(await start.firstPage("acct_A", "snapshot", undefined, [String(kind)], limit as number | undefined)).toBeUndefined();
  });
  it("shares the initial hello with a concurrent reports read only once", async () => {
    const send = vi.fn(async () => response());
    vi.stubGlobal("fetch", send);
    await boot();
    const { serverHello } = await import("../app/hello");
    const [report, shell] = await Promise.all([serverHello(), serverHello()]);
    expect(report?.features.bootstrap).toBe(1);
    expect(shell).toEqual(report);
    expect(send).toHaveBeenCalledTimes(1);
  });
  it("lets ordinary reads go within the confirm budget and never replaces a consumed read", async () => {
    let finish!: (response: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(resolve => { finish = resolve; })));
    const start = await boot();
    let returned = false;
    const result = start.firstRead("/auth/session").then(value => { returned = true; return value; });
    await vi.advanceTimersByTimeAsync(400);
    expect(returned).toBe(true);
    expect(await result).toBeUndefined();
    finish(response());
    await vi.advanceTimersByTimeAsync(5);
    expect(await start.firstRead("/auth/session")).toBeUndefined();
    expect(await start.firstRead("/hello")).toMatchObject({ product: "ohmail" });
    expect(start.firstReceipt("acct_A")).toBeUndefined();
  });
  it("only advances a wait from the supplied page once its cursor is stored", async () => {
    const { encodeSeqCursor } = await import("@ohmail/client-engine");
    vi.stubGlobal("fetch", vi.fn(async () => response()));
    const start = await boot();
    expect(await start.firstPage("acct_A", "snapshot")).toBeDefined();
    expect(start.firstReceipt("acct_A", () => "0")).toBeUndefined();
    expect(start.firstReceipt("acct_A", () => encodeSeqCursor(7))).toEqual({ seq: "7", receivedAt: Date.now() });
    expect(start.firstReceipt("acct_A", () => encodeSeqCursor(7))).toBeUndefined();
  });
  it("does not relearn refused record kinds from the fallback hello in this build", async () => {
    const send = vi.fn().mockResolvedValueOnce(json(400, { error: { code: "unsupported_version" } }))
      .mockResolvedValueOnce(json(200, { product: "ohmail", needsSetup: false, features: { bootstrap: 1 } }));
    vi.stubGlobal("fetch", send);
    const start = await boot();
    expect(await start.firstRead("/hello")).toBeUndefined();
    const hello = await import("../app/hello");
    const live = hello.serverHello();
    await vi.advanceTimersByTimeAsync(3500);
    expect((await live)?.features.bootstrap).toBe(1);
    expect(start.canBootstrap("acct_A", "/api")).toBe(false);
    const again = await boot(false);
    expect(again.starting()).toBe(false);
    expect(send).toHaveBeenCalledTimes(2);
  });
  it("aborts the page request once the engine takes the ordinary path", async () => {
    let sent: AbortSignal | null | undefined;
    let finish!: (res: Response) => void;
    vi.stubGlobal("fetch", vi.fn((_url: string, init: RequestInit) => {
      sent = init.signal;
      return new Promise<Response>(resolve => { finish = resolve; });
    }));
    const start = await boot();
    const page = start.firstPage("acct_A", "snapshot");
    await vi.advanceTimersByTimeAsync(301);
    expect(await page).toBeUndefined();
    expect(sent?.aborted).toBe(true);
    finish(response());
    await vi.advanceTimersByTimeAsync(1);
    expect(await start.firstRead("/hello")).toBeUndefined();
    expect(start.firstReceipt("acct_A")).toBeUndefined();
  });
  it.each([400, 404])("clears the old hint before rejecting a changed session (%i)", async status => {
    let finish!: (response: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(resolve => { finish = resolve; })));
    const start = await boot();
    const reading = start.firstRead("/hello");
    await vi.advanceTimersByTimeAsync(1);
    document.cookie = "__Host-tf_owner=acct_B; Path=/; Secure";
    finish(json(status, {}));
    expect(await reading).toBeUndefined();
    expect(start.canBootstrap("acct_A", "/api")).toBe(false);
  });
  it("clears an unsupported early hint before the shell claims the answer", async () => {
    const send = vi.fn(async () => response());
    vi.stubGlobal("fetch", send);
    const module = await import("../app/bootstrap-script");
    await load();
    const start = await import("../app/bootstrap-answer");
    const { readOwner } = await import("@ohmail/app-logic/storage/owner-cookie");
    const script = module.bootstrapScript();
    const run = () => Function(script)();
    document.cookie = "__Host-tf_family=family; Path=/; Secure";
    try {
      run();
      expect(send).not.toHaveBeenCalled();
      start.noteBootstrap("acct_A", true);
      localStorage.setItem("ohmail.session.mintedAt", "1");
      run();
      expect(send).not.toHaveBeenCalled();
      localStorage.setItem("ohmail.session.mintedAt", String(Date.now()));
      send.mockResolvedValueOnce(json(404, {}));
      run();
      await flush();
      expect(send).toHaveBeenCalledTimes(1);
      expect(start.canBootstrap("acct_A", "/api")).toBe(false);
    } finally {
      delete window.ohmailEarlyPage;
      document.cookie = "__Host-tf_family=; Path=/; Secure; Max-Age=0";
    }
  });
  it.each([4999, 5000])("uses the stored page once and tests its age at the real wait (%i)", async age => {
    const sent: (string | null)[] = [];
    const answer = Promise.withResolvers<Response>();
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("/bootstrap?")) return response();
      sent.push(new Headers(init?.headers).get("x-ohmail-wait"));
      return sent.length === 1 ? answer.promise : new Promise<Response>(() => {});
    }));
    const start = await boot();
    const { browserWake } = await import("../app/browser-wake");
    const { encodeSeqCursor } = await import("@ohmail/client-engine");
    expect(await start.firstPage("acct_A", "snapshot")).toBeDefined();
    const make = browserWake(vi.fn(), {
      sse: false, syncWait: true, bootstrap: 1, staging: false, ai: false, pairing: false,
    }, "acct_A", false, () => "acct_A", () => encodeSeqCursor(7))!;
    await vi.advanceTimersByTimeAsync(age);
    const first = make();
    const frames: string[] = [];
    for (const name of ["open", "ready", "ping", "sync"] as const) first.addEventListener(name, () => frames.push(name));
    try {
      await vi.advanceTimersByTimeAsync(1);
      expect(sent).toEqual(["7"]);
      expect(first.readyState).toBe(age < 5000 ? 1 : 0);
      expect(frames).toEqual(age < 5000 ? ["ready"] : []);
      answer.resolve(Response.json({ seq: "7" }, { headers: { "x-ohmail-account": "acct_A" } }));
      await vi.advanceTimersByTimeAsync(1);
      expect(frames).toEqual(age < 5000 ? ["ready", "ping"] : ["open", "ready"]);
    } finally { first.close(); }
    const next = make();
    try {
      await vi.advanceTimersByTimeAsync(1);
      expect(sent).toEqual(["7", "start"]);
    } finally { next.close(); }
  });
  it("reports the refusal category without copying the malformed value", async () => {
    const send = vi.fn(async () => response("private contents"));
    vi.stubGlobal("fetch", send);
    const start = await boot();
    expect(await start.firstRead("/hello")).toBeUndefined();
    expect(console.warn).toHaveBeenCalledWith("bootstrap", "account");
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain("private contents");
  });
  it("takes an authenticated early page once without a second fetch", async () => {
    const send = vi.fn(async () => response());
    vi.stubGlobal("fetch", send);
    const module = await import("../app/bootstrap-script");
    await load();
    const start = await import("../app/bootstrap-answer");
    const { readOwner } = await import("@ohmail/app-logic/storage/owner-cookie");
    const script = module.bootstrapScript();
    const run = () => Function(script)();
    document.cookie = "__Host-tf_family=family; Path=/; Secure";
    try {
      run();
      expect(send).not.toHaveBeenCalled();
      start.noteBootstrap("acct_A", true);
      localStorage.setItem("ohmail.session.mintedAt", "1");
      run();
      expect(send).not.toHaveBeenCalled();
      localStorage.setItem("ohmail.session.mintedAt", String(Date.now()));
      const answer = await response().json();
      answer.session.familyId = "family";
      const res = json(200, answer);
      res.headers.set("x-ohmail-account", "acct_A");
      send.mockResolvedValueOnce(res);
      run();
      await flush();
      expect(send).toHaveBeenCalledTimes(1);
      start.beginBootstrap("acct_A", readOwner);
      expect(await start.firstRead("/hello")).toMatchObject({ product: "ohmail" });
      expect(send).toHaveBeenCalledTimes(1);
      expect(script).not.toContain("acct_A");
    } finally {
      document.cookie = "__Host-tf_family=; Path=/; Secure; Max-Age=0";
    }
  });
  it("asks once, names the account and releases a section after one read", async () => {
    const fetcher = vi.fn(async (_url: string, _init: RequestInit) => response());
    vi.stubGlobal("fetch", fetcher);
    const start = await boot();
    expect(await start.firstRead("/auth/session")).toMatchObject({ scope: "full" });
    expect(await start.firstRead("/auth/session")).toBeUndefined();
    expect(await start.firstRead("/consent")).toBeUndefined();
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toContain("/api/bootstrap?v=1");
    expect(init.cache).toBe("no-store");
    expect(new Headers(init.headers).get("x-ohmail-expected-account")).toBe("acct_A");
    await vi.advanceTimersByTimeAsync(30000);
    expect(await start.firstRead("/hello")).toBeUndefined();
  });
  it.each([401, 402, 403, 409, 410, 429, 503, 404, 400])("remembers only an unavailable version across reloads (%i)", async status => {
    const send = vi.fn().mockResolvedValueOnce(json(status, { error: { code: "unsupported_version" } }))
      .mockResolvedValueOnce(response());
    vi.stubGlobal("fetch", send);
    const start = await boot();
    expect(await start.firstRead("/hello")).toBeUndefined();
    expect(await start.firstRead("/auth/session")).toBeUndefined();
    expect(send).toHaveBeenCalledTimes(1);
    const again = await boot(false);
    expect(!!await again.firstRead("/hello")).toBe(![400, 404].includes(status));
    expect(send).toHaveBeenCalledTimes([400, 404].includes(status) ? 1 : 2);
  });
  it.each(["body", "header", "missing", "sign-out", "jar", "late", "malformed"])("drops the whole page on a %s mismatch or timeout", async reason => {
    let finish!: (res: Response) => void;
    const send = vi.fn(() => new Promise<Response>(resolve => { finish = resolve; }));
    vi.stubGlobal("fetch", send);
    const start = await boot();
    const reading = start.firstRead("/hello");
    await vi.advanceTimersByTimeAsync(1);
    if (reason === "jar") document.cookie = "__Host-tf_owner=acct_B; Path=/; Secure";
    if (reason === "sign-out") (await import("../app/api-client")).blockApiOwner();
    if (reason === "late") {
      await vi.advanceTimersByTimeAsync(6000);
      expect(await reading).toBeUndefined();
    }
    const subject = "Synthetic private subject";
    finish(reason === "malformed" ? json(200, { subject }) :
      response(reason === "body" ? "acct_B" : "acct_A", reason === "missing" ? "" : reason === "header" ? "acct_B" : "acct_A"));
    expect(await reading).toBeUndefined();
    expect(await start.firstPage("acct_A", "snapshot")).toBeUndefined();
    expect(send).toHaveBeenCalledTimes(1);
    expect(JSON.stringify([vi.mocked(console.warn).mock.calls, vi.mocked(console.error).mock.calls])).not.toContain(subject);
  });
  it("refuses a malformed optional read before publishing the session", async () => {
    const data = await response().json();
    data.mail.mailboxes = { items: "not a list" };
    const answer = json(200, data);
    answer.headers.set("x-ohmail-account", "acct_A");
    vi.stubGlobal("fetch", vi.fn(async () => answer));
    const start = await boot();
    expect(await start.firstRead("/auth/session")).toBeUndefined();
    expect(await start.firstPage("acct_A", "snapshot")).toBeUndefined();
  });
  it("falls back for exactly one missing section and revalidates a consumed one", async () => {
    const send = vi.fn().mockResolvedValueOnce(response())
      .mockResolvedValueOnce(json(200, { dormancyDays: 30 }))
      .mockResolvedValueOnce(json(200, { metered: true }));
    vi.stubGlobal("fetch", send);
    const start = await boot();
    const { api } = await import("../app/api-client");
    expect(await api("/account/access")).toEqual({ metered: false });
    expect(await api("/consent")).toEqual({ dormancyDays: 30 });
    expect(send).toHaveBeenCalledTimes(2);
    expect(await api("/account/access")).toEqual({ metered: true });
    expect(send).toHaveBeenCalledTimes(3);
    start.dropBootstrap();
  });

  it("lets the first list paint before speculative bodies while an open goes straight through", async () => {
    const base = await response().json();
    base.mail.mirror.page.changes.push({ type: "message", id: "fixture" });
    const answer = json(200, base);
    answer.headers.set("x-ohmail-account", "acct_A");
    vi.stubGlobal("fetch", vi.fn(async () => answer));
    const start = await boot();
    expect(await start.firstPage("acct_A", "snapshot")).toBeDefined();
    const path = "/messages/bodies?ids=fixture";
    expect(start.afterFirstPaint(path, "high")).toBeUndefined();
    let ready = false;
    const paint = start.afterFirstPaint(path);
    expect(paint).toBeDefined();
    expect(start.afterFirstPaint("/sync?since=fixture")).toBe(paint);
    expect(start.afterFirstPaint("/sync?since=fixture&peek=1")).toBeUndefined();
    const background = paint?.then(() => { ready = true; });
    await vi.advanceTimersByTimeAsync(0);
    expect(ready).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    await background;
    expect(ready).toBe(true);
  });
});

it("keeps every old read free when the last hello did not advertise a start", async () => {
  const { client } = await load();
  const { beginBootstrap, starting } = await import("../app/bootstrap-answer");
  const { readOwner } = await import("@ohmail/app-logic/storage/owner-cookie");
  beginBootstrap("acct_A", readOwner);
  expect(starting()).toBe(false);
  await client.api("/account/access");
  expect(sent).toEqual(["/api/account/access"]);
});
it("clears the previous hello hint when the account changes or signs out", async () => {
  const { client } = await load();
  const hello = await import("../app/hello");
  const start = await import("../app/bootstrap-answer");
  vi.stubGlobal("fetch", async () => json(200, { product: "ohmail", needsSetup: false, features: { bootstrap: 1 } }));
  await hello.serverHello();
  expect(start.canBootstrap("acct_A", "/api")).toBe(true);
  expect(start.canBootstrap("acct_B", "/api")).toBe(false);
  expect(start.canBootstrap("acct_A", "/other")).toBe(false);
  client.bindApiOwner("acct_B");
  expect(start.canBootstrap("acct_A", "/api")).toBe(false);
  client.bindApiOwner("acct_A");
  await hello.serverHello();
  expect(start.canBootstrap("acct_A", "/api")).toBe(true);
  client.blockApiOwner();
  expect(start.canBootstrap("acct_A", "/api")).toBe(false);
});
