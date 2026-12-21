/** @vitest-environment jsdom */
/** @vitest-environment-options {"url":"https://localhost/"} */
/**
 * A LIST READ WITH A PERSON'S WORDS (Trash's and a folder's field) leaves the web app with the words in a body, as
 * Search's do, so no request path carries them; a list read without words stays a plain read, and a server older than
 * the field is asked the list without the words.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

process.env.NEXT_PUBLIC_API_BASE = "/api";

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

async function load() {
  vi.resetModules();
  const truth = await import("@ohmail/app-logic/session/session-truth");
  const client = await import("../app/api-client");
  await import("../app/session-refresh");
  client.bindApiOwner("acct_A");
  return { truth, client };
}

beforeEach(() => {
  document.cookie = "__Host-tf_owner=acct_A; Path=/; Secure";
  document.cookie = "__Host-tf_csrf=c0; Path=/; Secure";
  window.localStorage.clear();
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
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("a list read with a person's words carries them in a body, never in a request path", async () => {
  const { truth } = await load();
  const requests: { path: string; init?: RequestInit }[] = [];
  let older = false;
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    requests.push({ path, init });
    if (older && init?.method === "POST") return json(405, { error: { code: "method_not_allowed", message: "no" } });
    return json(200, { items: [], nextCursor: null });
  });
  try {
    await truth.sessionFetch("/api/messages?view=trash&q=brass%20lantern", { priority: "high" });
    await truth.sessionFetch("/api/messages?view=folder&folderId=f1&q=rose");
    // Without words a list read is what it was.
    await truth.sessionFetch("/api/messages?view=trash");
    expect(requests.map((r) => [r.init?.method ?? "GET", r.path])).toEqual([
      ["POST", "/api/messages"], ["POST", "/api/messages"], ["GET", "/api/messages?view=trash"],
    ]);
    expect(JSON.parse(String(requests[0]?.init?.body)).query).toBe("view=trash&q=brass%20lantern");
    expect(new Headers(requests[0]?.init?.headers).has("x-csrf-token")).toBe(true);
    // A server older than the list field refuses the body: the list is read without the words, never with them in it.
    older = true;
    requests.length = 0;
    const res = await truth.sessionFetch("/api/messages?view=folder&folderId=f1&q=rose");
    expect(res.status).toBe(200);
    expect(requests.map((r) => [r.init?.method ?? "GET", r.path])).toEqual([
      ["POST", "/api/messages"], ["GET", "/api/messages?view=folder&folderId=f1"],
    ]);
  } finally {
    vi.unstubAllGlobals();
  }
});
