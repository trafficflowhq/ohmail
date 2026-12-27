/**
 * A wake click with two mailbox tabs open: the worker asks them one by one in order and focuses
 * the first that accepts. Only when all decline does it open a new window.
 */
import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";

const WORKER = readFileSync(fileURLToPath(new URL("../public/sw.js", import.meta.url)), "utf8");

const registration = { owner: "account-current", family: "family-current", proof: "local-proof" };
const stored = { enabled: true, title: "ohmail", body: "New mail", registration };

type Handler = (event: { notification?: unknown; waitUntil(p: Promise<unknown>): void }) => void;

/** The worker over stubs: the given mailbox tabs, each answering with the reply it was handed. */
function workerWith(tabs: { url: string; reply: boolean }[]) {
  const handlers = new Map<string, Handler[]>();
  const asked: string[] = [];
  const openWindow = vi.fn(async () => undefined);
  const clients = tabs.map((tab) => ({
    url: tab.url,
    focus: vi.fn(),
    postMessage: (_message: unknown, ports: MessagePort[]) => {
      asked.push(tab.url);
      ports[0]!.postMessage(tab.reply);
    },
  }));
  const self = {
    location: { search: "" },
    addEventListener: (type: string, handler: Handler) => {
      handlers.set(type, [...(handlers.get(type) ?? []), handler]);
    },
    navigator: { locks: { request: async (_name: string, _options: unknown, draw: () => Promise<boolean>) => draw() } },
    cookieStore: { get: async (name: string) => ({ value: name === "tf_owner" ? registration.owner : registration.family }) },
    clients: { matchAll: async () => clients, claim: async () => undefined, openWindow },
    registration: { scope: "https://mail.example/", showNotification: async () => undefined },
    skipWaiting: async () => undefined,
  };
  const caches = { open: async () => ({ match: async () => new Response(JSON.stringify(stored)) }) };
  runInNewContext(WORKER, { self, caches, crypto: webcrypto, TextEncoder, AbortController, MessageChannel, URL, setTimeout, clearTimeout });
  const click = () => {
    const waits: Promise<unknown>[] = [];
    for (const handler of handlers.get("notificationclick") ?? []) {
      handler({
        notification: { tag: "ohmail-new-mail", data: { wake: registration.proof }, close: vi.fn() },
        waitUntil: (pending) => { waits.push(pending); },
      });
    }
    return Promise.all(waits);
  };
  return { click, asked, openWindow, clients };
}

const firstUrl = "https://mail.example/mailbox#/ohbox";
const secondUrl = "https://mail.example/mailbox#/settings";

it("asks the next mailbox tab when the first one declines the wake", async () => {
  const worker = workerWith([{ url: firstUrl, reply: false }, { url: secondUrl, reply: true }]);
  await worker.click();
  expect(worker.asked).toEqual([firstUrl, secondUrl]);
  expect(worker.clients[1]!.focus).toHaveBeenCalledTimes(1);
  expect(worker.clients[0]!.focus).not.toHaveBeenCalled();
  expect(worker.openWindow).not.toHaveBeenCalled();
});

it("focuses the first tab and opens no new window when it accepts at once", async () => {
  const worker = workerWith([{ url: firstUrl, reply: true }, { url: secondUrl, reply: true }]);
  await worker.click();
  expect(worker.asked).toEqual([firstUrl]);
  expect(worker.clients[0]!.focus).toHaveBeenCalledTimes(1);
  expect(worker.openWindow).not.toHaveBeenCalled();
});