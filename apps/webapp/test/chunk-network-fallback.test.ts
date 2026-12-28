/**
 * A chunk still loads from the network when the cache cannot be reclaimed: opening or
 * listing the cache that fails must not hold back the response, and the recovery runs
 * in the background on the event.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
const WORKER = readFileSync(fileURLToPath(new URL("../public/sw.js", import.meta.url)), "utf8");
const scope = "https://example.test/";
const chunkUrl = scope + "_next/static/chunks/week.js";

type CacheStub = { match(request: Request): Promise<Response | undefined> };
type Caches = {
  open: (name: string) => Promise<CacheStub>;
  keys: () => Promise<string[]>;
};
type Handler = (event: {
  request?: Request;
  clientId?: string;
  source?: unknown;
  data?: unknown;
  respondWith?(reply: Promise<Response>): void;
  waitUntil(promise: Promise<unknown>): void;
}) => void;

function workerWith(caches: Caches, fetch: ReturnType<typeof vi.fn>) {
  const handlers = new Map<string, Handler[]>();
  const client = { id: "a", url: scope };
  const self = {
    location: { search: "?assets" },
    registration: { scope },
    clients: { matchAll: async () => [client], claim: async () => undefined },
    addEventListener: (type: string, handler: Handler) => {
      handlers.set(type, [...(handlers.get(type) ?? []), handler]);
    },
  };
  runInNewContext(WORKER, { self, caches, fetch, URL, setTimeout, clearTimeout });
  return handlers;
}

/** The page checks in with the current build; the worker finishes its maintenance. */
async function checkIn(handlers: Map<string, Handler[]>) {
  const waits: Promise<unknown>[] = [];
  for (const handler of handlers.get("message") ?? []) {
    handler({
      source: { id: "a", url: scope }, data: { build: "current" },
      waitUntil: (promise) => { waits.push(promise); },
    });
  }
  await Promise.all(waits);
}

function requestChunk(handlers: Map<string, Handler[]>) {
  const waits: Promise<unknown>[] = [];
  let reply: Promise<Response> | undefined;
  for (const handler of handlers.get("fetch") ?? []) {
    handler({
      request: new Request(chunkUrl), clientId: "a",
      respondWith: (promise) => { reply = promise; },
      waitUntil: (promise) => { waits.push(promise); },
    });
  }
  return { reply: reply!, waits };
}

it("loads a chunk from the network when opening the cache fails for capacity", async () => {
  const caches: Caches = {
    open: async () => ({ match: async () => undefined }),
    keys: async () => [] as string[],
  };
  const fetch = vi.fn(async () => new Response("network"));
  const handlers = workerWith(caches, fetch);
  await checkIn(handlers);
  caches.open = async () => {
    throw Object.assign(new Error("full"), { name: "QuotaExceededError" });
  };
  caches.keys = async () => {
    throw new Error("unavailable");
  };
  const { reply, waits } = requestChunk(handlers);
  expect((await (await reply).text())).toBe("network");
  expect(fetch).toHaveBeenCalledTimes(1);
  await Promise.all(waits);
});

it("answers from its own copy while the cache is healthy", async () => {
  const caches: Caches = {
    open: async () => ({ match: async () => new Response("cache") }),
    keys: async () => [] as string[],
  };
  const fetch = vi.fn(async () => new Response("network"));
  const handlers = workerWith(caches, fetch);
  await checkIn(handlers);
  const { reply, waits } = requestChunk(handlers);
  expect((await (await reply).text())).toBe("cache");
  expect(fetch).not.toHaveBeenCalled();
  await Promise.all(waits);
});