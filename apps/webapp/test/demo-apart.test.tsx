/** @vitest-environment jsdom */
/**
 * THE DEMO'S INVENTED MAIL COMES WITH THE DEMO'S PAGE, NEVER WITH A MAILBOX. The shell asks for it through
 * `app-logic/session/demo-world.ts`. Without the page there is no demo and no other engine in its place; a tab that turns
 * from a mailbox into the demo stops the mailbox first, waits for the page and only then draws the demo.
 */
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import messages from "../messages/en.json";
import { clearSignedInSync, serveSignedInSync, SYNC_FIXTURE_OWNER, writeSignedInSync } from "./fixtures/signed-in-sync";

(globalThis as unknown as { React: unknown }).React = React;
process.env.NEXT_PUBLIC_API_BASE = "/api";
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = React.createElement;
const act = (React as unknown as { act: (cb: () => Promise<void> | void) => Promise<void> }).act;

let requests: string[] = [];
let originalFetch: typeof globalThis.fetch;
let root: Root | null = null;

beforeEach(() => {
  vi.useFakeTimers();
  requests = [];
  originalFetch = globalThis.fetch;
  globalThis.fetch = vi.fn(serveSignedInSync(async (input) => {
    const url = String(input);
    requests.push(url);
    if (url.endsWith("/auth/refresh")) return new Response(null, { status: 204 });
    if (url.endsWith("/hello")) return Response.json({ product: "ohmail", needsSetup: false, features: { sse: false } });
    if (url.includes("/sync/snapshot")) return Response.json({ error: { code: "not_found", message: "none" } }, { status: 404 });
    if (url.includes("/sync")) {
      return Response.json({
        changes: { creates: [], updates: [], moves: [], deletes: [] }, cursor: "c1", hasMore: false, serverTime: "2026-08-02T00:00:00.000Z",
      });
    }
    return Response.json({});
  }));
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(async () => {
  if (root) await act(() => { root!.unmount(); });
  root = null;
  document.body.innerHTML = "";
  globalThis.fetch = originalFetch;
  clearSignedInSync();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

/** What a broken page load draws in the app: its error screen. */
class Screen extends React.Component<{ children?: React.ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } { return { failed: true }; }
  override render(): React.ReactNode { return this.state.failed ? "could not open" : this.props.children; }
}

/** The provider over a signed-in account, with the engine it stands on written into the page. */
async function mailbox(loadDemo: () => Promise<unknown>, demoFirst = false) {
  const { EngineProvider, useEngine, useResolvedDemoMode } = await import("../app/shell/engine.js");
  function Stands() {
    const engine = useEngine();
    const adapter = (engine as unknown as { adapter: object }).adapter;
    const mail = adapter.constructor.name === "FixturesAdapter" ? "the invented mail" : "the server";
    return h("p", null, `${useResolvedDemoMode() ? "demo" : "mailbox"} on ${mail}`);
  }
  const resolveOwner = async () => {
    writeSignedInSync();
    return { kind: "owner", accountId: SYNC_FIXTURE_OWNER } as const;
  };
  const container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  const draw = (demo: boolean) => act(async () => {
    root!.render(h(NextIntlClientProvider, {
      locale: "en", messages, timeZone: "UTC",
      children: h(Screen, null, h(EngineProvider, { demo, resolveOwner, loadDemo, children: h(Stands) })),
    }));
  });
  await draw(demoFirst);
  await tick(100);
  return { draw, says: () => container.textContent ?? "" };
}

describe("the demo's mail, apart from the shell", () => {
  it("refuses a demo whose page was not loaded, and builds no other engine for it", async () => {
    const { createEngine } = await import("../app/shell/engine-config.js");
    expect(() => createEngine(true, { NEXT_PUBLIC_API_BASE: "/api" })).toThrow(/before its page was loaded/);
    expect(requests).toEqual([]);
  });

  it("hands a page that will not load to the error screen instead of waiting for ever", async () => {
    const page = await mailbox(async () => { throw new Error("the network is gone"); });
    await page.draw(true);
    await tick(100);
    expect(page.says()).toBe("could not open");
  });

  it("waits for the page as well where the address had turned into the demo's before the mailbox opened", async () => {
    writeSignedInSync();
    const load = vi.fn(() => new Promise<never>(() => {}));
    const page = await mailbox(load, true);
    await tick(60_000);
    expect(load).toHaveBeenCalledTimes(1);
    expect(page.says()).not.toMatch(/could not open|(mailbox|demo) on/);
    expect(requests).toEqual([]);
  });

  // Last: from here on the demo's page is loaded.
  it("stops the mailbox while the demo's page is on its way, then draws the demo", async () => {
    const { FixturesAdapter } = await import("@ohmail/testing/adapter");
    const { giveDemoWorld } = await import("@ohmail/app-logic/session/demo-world");
    let arrive: () => void = () => {};
    const load = vi.fn(() => new Promise<void>((done) => {
      arrive = () => { giveDemoWorld(() => new FixturesAdapter()); done(); };
    }));
    const page = await mailbox(load);
    expect(page.says()).toBe("mailbox on the server");
    expect(load, "a mailbox loaded the demo").not.toHaveBeenCalled();

    await page.draw(true);
    const before = requests.length;
    await tick(60_000);
    expect(page.says(), "the mailbox stayed under the demo's address").not.toMatch(/(mailbox|demo) on/);
    expect(requests.slice(before), "the page asked the server under the demo's address").toEqual([]);
    expect(load).toHaveBeenCalledTimes(1);

    await act(async () => { arrive(); });
    await tick(60_000);
    expect(page.says()).toBe("demo on the invented mail");
    expect(requests.slice(before)).toEqual([]);
  });
});
