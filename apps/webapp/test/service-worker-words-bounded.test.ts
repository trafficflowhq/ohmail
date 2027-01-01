/**
 * The service worker, run as the browser runs it: a wake while no window is visible draws the
 * words the page stored, two strings of at most 120 characters each, or nothing at all. Anything
 * of the origin can write that entry, and a notice stays on a locked screen until it is dismissed.
 */
import { createHash, webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const WORKER = readFileSync(fileURLToPath(new URL("../public/sw.js", import.meta.url)), "utf8");

type Handler = (event: { data?: unknown; notification?: unknown; waitUntil(p: Promise<unknown>): void }) => void;

type WorkerLock = { request(name: string, options: LockOptions, draw: () => Promise<boolean>): Promise<boolean> };
const unlocked: WorkerLock = { request: async (_name, _options, draw) => draw() };

/** The worker over a stub `self`: no visible window, and `entry` as the page last stored it. */
function workerWith(
  entry: () => unknown, locks: WorkerLock | null = unlocked, visible = () => false,
  clickClients?: unknown[],
  liveFamily: () => string | null = () => "family-current",
  liveOwner = () => "account-current",
  beforeLookup?: () => Promise<void>,
  assets?: { caches: object; fetch: typeof fetch },
  rescue = false,
) {
  const handlers = new Map<string, Handler[]>();
  const shown: { title: string; options: Record<string, unknown> }[] = [];
  const nudges: unknown[] = [];
  const openWindow = vi.fn(async () => undefined);
  const self = {
    location: { search: assets ? "?assets" : "" },
    addEventListener: (type: string, h: Handler) => { handlers.set(type, [...(handlers.get(type) ?? []), h]); },
    navigator: { locks },
    cookieStore: { get: async (name: string) => ({
      value: name === "tf_owner" ? liveOwner() : liveFamily(),
    }) },
    clients: {
      matchAll: async () => {
        await beforeLookup?.();
        return clickClients ?? (visible()
          ? [{ visibilityState: "visible", postMessage: (note: unknown) => { nudges.push(note); } }]
          : []);
      },
      claim: vi.fn(async () => undefined),
      openWindow,
    },
    registration: {
      scope: "https://mail.example/",
      showNotification: async (title: string, options: Record<string, unknown>) => { shown.push({ title, options }); },
    },
    skipWaiting: async () => undefined,
  };
  const caches = { open: async () => ({ match: async () => new Response(JSON.stringify(entry())) }) };
  const script = rescue ? WORKER.replace('const assetMode = "cache";', 'const assetMode = "repair";') : WORKER;
  runInNewContext(script, { self, caches, ...assets, crypto: webcrypto, TextEncoder, AbortController, MessageChannel, URL, setTimeout, clearTimeout });
  const fire = async (type: string, data: unknown = type === "push" ? boundPush(wake.registration) : undefined): Promise<void> => {
    const waits: Promise<unknown>[] = [];
    for (const h of handlers.get(type) ?? []) h({ data, notification: type === "notificationclick" ? data : undefined, waitUntil: (p) => { waits.push(p); } });
    await Promise.all(waits);
  };
  function dispatch(type: string, fields: object) {
    const waits: Promise<unknown>[] = [];
    for (const handle of handlers.get(type) ?? []) {
      handle({ ...fields, waitUntil: (done) => waits.push(done) });
    }
    return Promise.all(waits);
  }
  return { claim: self.clients.claim, handlers, fire, shown, nudges, openWindow, dispatch, scope: self.registration.scope };
}

it("registers no fetch handler in the notification worker", async () => {
  const { handlers, dispatch, scope } = workerWith(() => null);
  expect(handlers.has("push")).toBe(true);
  expect(handlers.has("fetch")).toBe(false);
  await expect(dispatch("message", {source: { id: "first", url: scope }, data: "purge"})).resolves.toEqual([]);
});

const wake = {
  enabled: true, title: "ohmail", body: "New mail",
  registration: { owner: "account-current", family: "family-current", proof: "local-proof" },
};

function boundPush({ owner, family }: { owner: string; family: string }) {
  return { text: () => JSON.stringify({
    type: "wake", binding: createHash("sha256").update(JSON.stringify([owner, family])).digest("hex"),
  }) };
}

it("drops an earlier account's push when the first window lookup outlives its session", async () => {
  const waiting = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  let current = wake;
  const worker = workerWith(() => current, unlocked, () => false, undefined,
    () => current.registration.family, () => current.registration.owner,
    () => { waiting.resolve(); return resume.promise; });
  const pushing = worker.fire("push", boundPush(wake.registration));
  await waiting.promise;
  current = { ...wake, registration: { owner: "account-replacement", family: "family-replacement", proof: "replacement-proof" } };
  resume.resolve();
  await pushing;
  expect(worker.shown).toEqual([]);
  await worker.fire("push", boundPush(current.registration));
  expect(worker.shown).toHaveLength(1);
});

it("tells a tab out of sight whether new mail is told without it", async () => {
  const askedOf = async (worker: ReturnType<typeof workerWith>) => {
    const answers: unknown[] = [];
    await worker.dispatch("message", {
      source: { id: "hidden", url: `${worker.scope}mailbox` }, data: { type: "ohmail:new-mail-told" },
      ports: [{ postMessage: (told: unknown) => { answers.push(told); } }],
    });
    return answers;
  };
  expect(await askedOf(workerWith(() => wake)), "a wake is drawn here").toEqual([true]);
  expect(await askedOf(workerWith(() => null, unlocked, () => true)), "another window is on screen").toEqual([true]);
  expect(await askedOf(workerWith(() => ({ ...wake, enabled: false }))), "a server without push keys").toEqual([false]);
  expect(await askedOf(workerWith(() => wake, unlocked, () => false, undefined, () => "family-replacement")), "armed for another session").toEqual([false]);
  expect(await askedOf(workerWith(() => wake, null)), "a browser whose worker cannot draw a wake").toEqual([false]);
});

it.each(["family-replacement", null])("does not route a closed-window wake once its family is %s", async (family) => {
  const focus = vi.fn();
  const navigate = vi.fn();
  const worker = workerWith(() => wake, unlocked, () => false, [{
    url: "https://mail.example/mailbox#/settings", focus, navigate,
  }], () => family);
  await worker.fire("notificationclick", {
    tag: "ohmail-new-mail", data: { wake: wake.registration.proof }, close: vi.fn(),
  });
  expect(navigate).not.toHaveBeenCalled();
  expect(worker.openWindow).not.toHaveBeenCalled();
  expect(focus).not.toHaveBeenCalled();
});

it("leaves a mailbox window alone when it refuses the current wake's session", async () => {
  const focus = vi.fn();
  const navigate = vi.fn(async () => ({ focus }));
  const worker = workerWith(() => wake, unlocked, () => false, [{
    url: "https://mail.example/mailbox#/settings", focus, navigate,
    postMessage: (_message: unknown, [port]: MessagePort[]) => port.postMessage(false),
  }]);
  await worker.fire("notificationclick", {
    tag: "ohmail-new-mail", data: { wake: wake.registration.proof }, close: vi.fn(),
  });
  expect(navigate).not.toHaveBeenCalled();
  expect(focus).not.toHaveBeenCalled();
  expect(worker.openWindow).toHaveBeenCalledWith("https://mail.example/?wake=1#wake=local-proof");
});

it.each([undefined, "older-proof"])("does not open a window for a wake with proof %s", async (proof) => {
  const worker = workerWith(() => wake);
  await worker.fire("notificationclick", {
    tag: "ohmail-new-mail", data: { wake: proof }, close: vi.fn(),
  });
  expect(worker.openWindow).not.toHaveBeenCalled();
});

const words = (n: number): string => "w".repeat(n);

describe("the worker draws two strings of at most 120 characters each, or nothing", () => {
  it("draws nothing for a title of 121 characters, nor for a body of 121", async () => {
    for (const [title, body] of [[words(121), words(10)], [words(10), words(121)]] as const) {
      const w = workerWith(() => ({ ...wake, title, body }));
      await w.fire("push");
      expect(w.shown, `${title.length} and ${body.length}`).toEqual([]);
    }
  });

  it("draws 120 and 120 once, exactly those two strings", async () => {
    const title = words(120);
    const body = "b".repeat(120);
    const w = workerWith(() => ({ ...wake, title, body }));
    await w.fire("push");
    expect(w.shown).toHaveLength(1);
    expect(w.shown[0]!.title).toBe(title);
    expect(w.shown[0]!.options.body).toBe(body);
  });

  it("counts characters, not the halves a string is stored in", async () => {
    const w = workerWith(() => ({ ...wake, title: "\u{1F4EC}".repeat(120), body: "b" }));
    await w.fire("push");
    expect(w.shown).toHaveLength(1);
  });

  it("draws nothing for a message posted to it", async () => {
    const w = workerWith(() => wake);
    await w.fire("message", { type: "show", title: "Zqsubject", body: "Zqsender" });
    expect(w.shown).toEqual([]);
  });

  it.each([true, false])("waits for a pending write and uses its final enabled value %s", async (enabled) => {
    let current = { ...wake, body: "Old words" };
    let entered!: () => void;
    const started = new Promise<void>((resolve) => { entered = resolve; });
    let finish!: () => void;
    const release = new Promise<void>((resolve) => { finish = resolve; });
    const w = workerWith(() => current, {
      request: async (name, _options, draw) => {
        expect(name).toBe("ohmail-notify-state");
        entered();
        await release;
        return draw();
      },
    });
    const pushing = w.fire("push");
    await started;
    expect(w.shown).toEqual([]);
    current = { ...wake, enabled };
    finish();
    await pushing;
    expect(w.shown.map(({ options }) => options.body)).toEqual(enabled ? ["New mail"] : []);
  });

  it("does not draw without a shared worker-cache lock", async () => {
    const w = workerWith(() => wake, null);
    await w.fire("push");
    expect(w.shown).toEqual([]);
  });

  it("still passes a wake to the visible window without a shared worker-cache lock", async () => {
    const w = workerWith(() => wake, null, () => true);
    await w.fire("push");
    expect(w.shown).toEqual([]);
    expect(w.nudges).toEqual([{ type: "ohmail:wake" }]);
  });

  it("draws nothing when a worker-cache lock does not become available", async () => {
    vi.useFakeTimers();
    try {
      const w = workerWith(() => wake, {
        request: (_name, { signal }) => new Promise((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
        }),
      });
      const pushing = w.fire("push");
      await vi.advanceTimersByTimeAsync(4_000);
      await pushing;
      expect(w.shown).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});

it("focuses the tab that accepts a tapped calendar notice's opaque handle", async () => {
  const focusFirst = vi.fn();
  const focusOwner = vi.fn();
  const handle = "6e0a4c1e-0000-4000-8000-000000000001";
  const received: unknown[] = [];
  const first = {
    url: "https://mail.example/mailbox",
    focus: focusFirst,
    postMessage: (_message: unknown, [port]: MessagePort[]) => port.postMessage(false),
  };
  const owner = {
    url: first.url,
    focus: focusOwner,
    postMessage: (message: unknown, [port]: MessagePort[]) => {
      received.push(message);
      port.postMessage(true);
    },
  };
  const worker = workerWith(() => null, unlocked, () => false, [first, owner]);
  await worker.fire("notificationclick", {
    tag: "ohmail-cal-alert", data: { stamp: 42, open: handle, event: "untrusted" }, close: vi.fn(),
  });
  expect(received).toEqual([{ type: "ohmail:notice-open", open: handle }]);
  expect(focusOwner).toHaveBeenCalledOnce();
  expect(focusFirst).not.toHaveBeenCalled();
});

it("asks the matching mailbox to open a closed-window wake without using payload data as a route", async () => {
  const focus = vi.fn();
  const navigate = vi.fn();
  const postMessage = vi.fn((_message: unknown, [port]: MessagePort[]) => port!.postMessage(true));
  const worker = workerWith(() => wake, unlocked, () => false, [{
    url: "https://mail.example/mailbox#/settings", focus, navigate, postMessage,
  }]);
  await worker.fire("notificationclick", {
    tag: "ohmail-new-mail",
    data: { wake: wake.registration.proof, href: "https://elsewhere.example/", messageId: "untrusted" },
    close: vi.fn(),
  });
  expect(postMessage).toHaveBeenCalledOnce();
  expect(postMessage.mock.lastCall?.[0]).toEqual({
    type: "ohmail:notice-open", wake: { owner: wake.registration.owner, family: wake.registration.family },
  });
  expect(postMessage.mock.lastCall?.[1]).toHaveLength(1);
  expect(focus).toHaveBeenCalledOnce();
  expect(navigate).not.toHaveBeenCalled();
  expect(worker.openWindow).not.toHaveBeenCalled();
});

it.each([
  ["ohmail-new-mail", "missing"],
  ["ohmail-new-mail", "negative"],
  ["ohmail-new-mail", "silent"],
  ["ohmail-cal-alert", "missing"],
  ["ohmail-cal-alert", "negative"],
  ["ohmail-cal-alert", "silent"],
])("ends the targeted %s tap after a %s acknowledgement", async (tag, acknowledgement) => {
  const focus = vi.fn();
  const navigate = vi.fn(async () => ({ focus }));
  const clients = acknowledgement === "missing" ? [] : [{
    url: "https://mail.example/mailbox#/settings",
    focus,
    navigate,
    postMessage: (_message: unknown, [port]: MessagePort[]) => {
      if (acknowledgement === "negative") port.postMessage(false);
      port.close();
    },
  }];
  const worker = workerWith(() => null, unlocked, () => false, clients);
  await worker.fire("notificationclick", {
    tag, data: { open: "6e0a4c1e-0000-4000-8000-000000000001" }, close: vi.fn(),
  });
  expect(navigate).not.toHaveBeenCalled();
  expect(worker.openWindow).not.toHaveBeenCalled();
  expect(focus).not.toHaveBeenCalled();
});

it("still focuses the first window for an unrelated notice kind", async () => {
  const focus = vi.fn();
  const navigate = vi.fn();
  const postMessage = vi.fn();
  const worker = workerWith(() => null, unlocked, () => false, [{
    url: "https://mail.example/mailbox#/settings", focus, navigate, postMessage,
  }]);
  await worker.fire("notificationclick", {
    tag: "ohmail-pairing", data: { open: "6e0a4c1e-0000-4000-8000-000000000001" }, close: vi.fn(),
  });
  expect(focus).toHaveBeenCalledOnce();
  expect(navigate).not.toHaveBeenCalled();
  expect(postMessage).not.toHaveBeenCalled();
});

function assetWorker(rescue = false) {
  const stores = new Map<string, Map<string, Response>>([["ohmail-notify-v1", new Map()]]);
  let quota = false;
  const clients: { id: string; url: string }[] = [];
  const network = vi.fn(async () => new Response("chunk", { headers: { "Content-Type": "text/javascript" } }));
  const caches = {
    keys: async () => [...stores.keys()],
    delete: async (name: string) => stores.delete(name),
    async open(name: string) {
      const store = stores.get(name) ?? new Map<string, Response>();
      stores.set(name, store);
      return {
        keys: async () => [...store.keys()].map((url) => new Request(url)),
        match: async (request: Request) => name === "ohmail-notify-v1"
          ? Response.json(wake) : store.get(request.url)?.clone(),
        async put(request: Request, response: Response) {
          if (quota) throw new DOMException("full", "QuotaExceededError");
          store.set(request.url, response);
        },
      };
    },
  };
  const worker = workerWith(() => wake, unlocked, () => false, clients, undefined, undefined, undefined, { caches, fetch: network }, rescue);
  async function message(id: string, data: unknown) {
    const source = { id, url: worker.scope, postMessage: vi.fn() };
    if (!clients.some((client) => client.id === id)) clients.push(source);
    await worker.dispatch("message", { source, data });
  }
  async function request(path: string, init: RequestInit = {}, clientId = "first", navigation = false) {
    const request = new Request(new URL(path, worker.scope), init);
    if (navigation) Object.defineProperty(request, "mode", { value: "navigate" });
    let reply: Promise<Response> | undefined;
    const waits = worker.dispatch("fetch", {
      request, clientId, respondWith(response: Promise<Response>) { reply = response; },
    });
    const received = await reply;
    await waits;
    return received;
  }
  return { ...worker, stores, network, clients, message, request, fill: () => { quota = true; } };
}

const chunk = "/_next/static/chunks/mail.js";
it("answers only local static builds and keeps the old tab's chunks through a release", async () => {
  const w = assetWorker();
  expect(await w.request(chunk)).toBeUndefined();
  await w.message("first", { build: "previous" });
  for (const path of ["/", "/api/bootstrap", "/api/mailboxes", "/__ohmail_notify_state", chunk + "?v=one", chunk + "?_rsc=one", "//other.invalid" + chunk]) {
    expect(await w.request(path)).toBeUndefined();
  }
  expect(await w.request(chunk, {}, "first", true)).toBeUndefined();
  expect(await w.request(chunk, { headers: { RSC: "1" } })).toBeUndefined();
  expect(await w.request(chunk, { method: "HEAD" })).toBeUndefined();
  expect(await w.request(chunk, { method: "POST" })).toBeUndefined();
  for (const name of ["compose", "calendar", "settings"]) {
    expect(await (await w.request(chunk + name))?.text()).toBe("chunk");
  }
  await w.message("second", { build: "current" });
  w.network.mockImplementation(async () => new Response(null, { status: 404 }));
  for (const name of ["compose", "calendar", "settings"]) {
    expect(await (await w.request(chunk + name))?.text()).toBe("chunk");
  }
  expect(w.network).toHaveBeenCalledTimes(3);
  expect((await w.request(chunk))?.status).toBe(404);
  expect((await w.request(chunk))?.status).toBe(404);
  expect(w.network).toHaveBeenCalledTimes(5);
});

it("keeps live builds and the newest two, then reclaims an abandoned build", async () => {
  const w = assetWorker();
  for (const build of ["old", "middle", "latest"]) await w.message(build, { build });
  expect(w.stores.has("ohmail-assets-old")).toBe(true);
  w.clients.splice(0);
  await w.fire("activate");
  expect([...w.stores.keys()]).toEqual(["ohmail-notify-v1", "ohmail-assets-middle", "ohmail-assets-latest"]);
});

it("survives an interrupted install, full storage and purge without losing push or notification taps", async () => {
  const w = assetWorker();
  await w.fire("install");
  await w.fire("push");
  expect(w.shown).toHaveLength(1);
  await w.message("first", { build: "old" });
  await w.message("first", { build: "current" });
  w.fill();
  expect(await (await w.request(chunk))?.text()).toBe("chunk");
  expect(w.stores.has("ohmail-assets-old")).toBe(false);
  await w.message("first", "purge");
  expect([...w.stores.keys()]).toEqual(["ohmail-notify-v1"]);
  expect(await w.request(chunk)).toBeUndefined();
  await w.fire("push");
  expect(w.shown).toHaveLength(2);
  await w.fire("notificationclick", { tag: "ohmail-new-mail", data: { wake: wake.registration.proof }, close: vi.fn() });
  expect(w.openWindow).toHaveBeenCalledOnce();
});

it("does not store personal responses, fallback HTML or server component streams under a static path", async () => {
  const w = assetWorker();
  await w.message("first", { build: "current" });
  for (const [key, value] of [
    ["content-type", "text/html"], ["content-type", "application/xhtml+xml"],
    ["content-type", "text/x-component"], ["cache-control", "private"], ["cache-control", "no-store"],
  ]) {
    w.network.mockImplementationOnce(async () => new Response("fallback", { headers: { [key]: value } }));
    expect(await (await w.request(chunk))?.text()).toBe("fallback");
  }
  expect(w.stores.get("ohmail-assets-current")?.size).toBe(0);
});

it("files a navigation's early script under the arriving page's own build", async () => {
  const w = assetWorker();
  await w.message("first", { build: "previous" });
  const early = w.request(chunk, {}, "arriving");
  await vi.waitFor(() => expect(w.network).toHaveBeenCalledOnce());
  await w.message("arriving", { build: "current" });
  expect(await (await early)?.text()).toBe("chunk");
  expect(w.stores.get("ohmail-assets-previous")?.size).toBe(0);
  expect(w.stores.get("ohmail-assets-current")?.size).toBe(1);
});

it("claims an uncontrolled page when it checks in with the active build", async () => {
  const w = assetWorker();
  await w.message("first", { build: "current", claim: true });
  expect(w.claim).toHaveBeenCalledOnce();
});

it("repairs immutable HTTP entries when a replacement disables asset caching", async () => {
  const w = assetWorker(true);
  w.stores.set("ohmail-assets-old", new Map());
  await w.fire("activate");
  expect(await w.request("/api/mailboxes")).toBeUndefined();
  expect(await (await w.request(chunk))?.text()).toBe("chunk");
  expect(w.network).toHaveBeenCalledWith(expect.any(Request), { cache: "reload" });
  expect([...w.stores.keys()]).toEqual(["ohmail-notify-v1"]);
});

it("refreshes cached scripts before an uncontrolled recovery navigation", async () => {
  const w = assetWorker(true);
  const script = new URL(chunk, w.scope).href;
  const paths = [script, new URL("/api/mailboxes", w.scope).href, script + "?query"];
  w.stores.set("ohmail-assets-old", new Map(paths.map((path) => [path, new Response()])));
  await w.fire("activate");
  expect(w.network.mock.calls).toEqual([[script, { cache: "reload" }]]);
});
