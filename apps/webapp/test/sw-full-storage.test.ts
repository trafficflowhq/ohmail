/**
 * A full disk frees only what `prune` would free: a build no open window named, and never
 * one of the two newest. With nothing to free, the write is given up and the answer is the
 * network's, as today; no window is reloaded or closed.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";

const WORKER = readFileSync(fileURLToPath(new URL("../public/sw.js", import.meta.url)), "utf8");
const scope = "https://example.test/";
const chunkUrl = scope + "_next/static/chunks/winter.js";

type Store = Map<string, Response>;
type Handler = (event: {
  request?: Request;
  clientId?: string;
  source?: unknown;
  data?: unknown;
  respondWith?(reply: Promise<Response>): void;
  waitUntil(promise: Promise<unknown>): void;
}) => void;

function workerWith(
  stores: Map<string, Store>,
  clients: { id: string; url: string; postMessage: () => void }[],
  network: ReturnType<typeof vi.fn>,
) {
  const handlers = new Map<string, Handler[]>();
  // The disk counts as full until a build goes; freeing one is what making a build go means.
  let full = false;
  const freed: string[] = [];
  const caches = {
    keys: async () => [...stores.keys()],
    async delete(name: string) {
      freed.push(name);
      const gone = stores.delete(name);
      if (gone) full = false;
      return gone;
    },
    async open(name: string) {
      const store = stores.get(name) ?? new Map<string, Response>();
      stores.set(name, store);
      return {
        match: async (request: Request) => store.get(request.url),
        async put(request: Request, response: Response) {
          // As a browser does: the answer is read first, and a body is read once.
          const body = await response.arrayBuffer();
          if (full) throw new DOMException("full", "QuotaExceededError");
          store.set(request.url, new Response(body));
        },
      };
    },
  };
  const self = {
    location: { search: "?assets" },
    registration: { scope },
    clients: { matchAll: async () => [...clients], claim: async () => undefined },
    addEventListener: (type: string, handler: Handler) => {
      handlers.set(type, [...(handlers.get(type) ?? []), handler]);
    },
  };
  runInNewContext(WORKER, { self, caches, fetch: network, URL, setTimeout, clearTimeout });
  return {
    handlers,
    freed,
    fill: () => { full = true; },
  };
}

type Worker = ReturnType<typeof workerWith>;

function seed(stores: Map<string, Store>, builds: string[]) {
  for (const build of builds) stores.set("ohmail-assets-" + build, new Map());
}

/** The window checks in with the build it stands on; the worker's maintenance finishes. */
async function checkIn(w: Worker, id: string, build: string) {
  const waits: Promise<unknown>[] = [];
  for (const handler of w.handlers.get("message") ?? []) {
    handler({
      source: { id, url: scope, postMessage: () => undefined },
      data: { build },
      waitUntil: (promise) => { waits.push(promise); },
    });
  }
  await Promise.all(waits);
}

function requestChunk(w: Worker, clientId: string) {
  const waits: Promise<unknown>[] = [];
  let reply: Promise<Response> | undefined;
  for (const handler of w.handlers.get("fetch") ?? []) {
    handler({
      request: new Request(chunkUrl), clientId,
      respondWith: (promise) => { reply = promise; },
      waitUntil: (promise) => { waits.push(promise); },
    });
  }
  return { reply: reply!, waits };
}

it("on a full disk keeps the build an open window stands on, and frees one nobody uses", async () => {
  const stores = new Map<string, Store>();
  const clients: { id: string; url: string; postMessage: () => void }[] = [];
  const network = vi.fn(async () => new Response("chunk", { headers: { "Content-Type": "text/javascript" } }));
  const w = workerWith(stores, clients, network);
  seed(stores, ["ember", "fern", "gale"]);
  clients.push({ id: "keeper", url: scope, postMessage: () => undefined });
  await checkIn(w, "keeper", "ember");
  w.fill();
  const { reply, waits } = requestChunk(w, "keeper");
  expect(await (await reply).text()).toBe("chunk");
  await Promise.all(waits);
  expect(w.freed).toEqual(["ohmail-assets-fern"]);
  expect(stores.has("ohmail-assets-ember")).toBe(true);
  expect(stores.has("ohmail-assets-gale")).toBe(true);
  expect(network).toHaveBeenCalledOnce();
});

it("frees an older build no window names and tries the failed write once more", async () => {
  const stores = new Map<string, Store>();
  const clients: { id: string; url: string; postMessage: () => void }[] = [];
  const network = vi.fn(async () => new Response("chunk", { headers: { "Content-Type": "text/javascript" } }));
  const w = workerWith(stores, clients, network);
  seed(stores, ["maple", "olive"]);
  clients.push({ id: "keeper", url: scope, postMessage: () => undefined });
  await checkIn(w, "keeper", "olive");
  // A build that appeared after the last sweep: nobody stands on it, and it is not newest.
  stores.set("ohmail-assets-quince", new Map());
  w.fill();
  const { reply, waits } = requestChunk(w, "keeper");
  expect(await (await reply).text()).toBe("chunk");
  await Promise.all(waits);
  expect(w.freed).toEqual(["ohmail-assets-maple"]);
  expect([...stores.get("ohmail-assets-olive")!.keys()]).toEqual([chunkUrl]);
  expect(stores.has("ohmail-assets-quince")).toBe(true);
});

it("with no window left, frees the oldest build and keeps the newer ones", async () => {
  const stores = new Map<string, Store>();
  const clients: { id: string; url: string; postMessage: () => void }[] = [];
  const network = vi.fn(async () => new Response("chunk", { headers: { "Content-Type": "text/javascript" } }));
  const w = workerWith(stores, clients, network);
  seed(stores, ["birch", "cedar"]);
  clients.push({ id: "keeper", url: scope, postMessage: () => undefined });
  await checkIn(w, "keeper", "cedar");
  stores.set("ohmail-assets-dahlia", new Map());
  clients.splice(0);
  w.fill();
  const { reply, waits } = requestChunk(w, "keeper");
  expect(await (await reply).text()).toBe("chunk");
  await Promise.all(waits);
  expect(w.freed).toEqual(["ohmail-assets-birch"]);
  expect(stores.has("ohmail-assets-cedar")).toBe(true);
  expect(stores.has("ohmail-assets-dahlia")).toBe(true);
  expect([...stores.get("ohmail-assets-cedar")!.keys()]).toEqual([chunkUrl]);
});

it("deletes nothing while the storage is not full", async () => {
  const stores = new Map<string, Store>();
  const clients: { id: string; url: string; postMessage: () => void }[] = [];
  const network = vi.fn(async () => new Response("chunk", { headers: { "Content-Type": "text/javascript" } }));
  const w = workerWith(stores, clients, network);
  seed(stores, ["heather", "ivory"]);
  clients.push({ id: "keeper", url: scope, postMessage: () => undefined });
  await checkIn(w, "keeper", "ivory");
  const { reply, waits } = requestChunk(w, "keeper");
  expect(await (await reply).text()).toBe("chunk");
  await Promise.all(waits);
  expect(w.freed).toEqual([]);
  expect([...stores.get("ohmail-assets-ivory")!.keys()]).toEqual([chunkUrl]);
  expect(network).toHaveBeenCalledOnce();
});