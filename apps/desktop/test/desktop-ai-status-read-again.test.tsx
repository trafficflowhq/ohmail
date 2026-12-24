/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { ThemeProvider } from "@ohmail/ui";
import { DesktopTestLocale } from "./_test-locale.js";
import type { LocalAiStatus } from "../src/local-ai.js";
import { AI_STATUS_RETRY_MS, useLocalAiStatus } from "../src/local-ai-status.js";
import { LocalSuggest } from "../src/local-suggest.js";

/**
 * THE SCREENER NEVER STAYS ON "CHECKING FOR A MODEL". At first setup on this computer the window asks the engine what
 * model the install has while the engine is still starting; that read finds nothing. The window asks again once the
 * engine serves, a few times shortly after a read that found nothing, and on the next focus of the window, so the
 * suggest control says what it can do instead of checking until the app restarts.
 */

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = React.createElement;
const act = (React as unknown as { act: (cb: () => Promise<void> | void) => Promise<void> }).act;

type Invoke = (command: string, payload?: Record<string, unknown>) => Promise<unknown>;
const host = globalThis as unknown as { __TAURI_INTERNALS__?: { invoke: Invoke; transformCallback?: unknown } };

function encode(status: number, body: string): Uint8Array {
  const meta = new TextEncoder().encode(JSON.stringify({ status, statusText: "OK", h: [] }));
  const payload = new TextEncoder().encode(body);
  const out = new Uint8Array(4 + meta.byteLength + payload.byteLength);
  new DataView(out.buffer).setUint32(0, meta.byteLength, false);
  out.set(meta, 4);
  out.set(payload, 4 + meta.byteLength);
  return out;
}

const UNSET: LocalAiStatus = {
  provider: null,
  available: false,
  unavailableReason: "not_configured",
  contentGoesTo: null,
  settings: {
    provider: null,
    anthropic: { classifyModel: "claude-haiku-4-5-20251001", draftModel: "claude-sonnet-5", hasKey: false },
    openai: { classifyModel: "gpt-4.1-mini", draftModel: "gpt-4.1", hasKey: false },
    ollama: { baseUrl: "http://127.0.0.1:11434", classifyModel: "llama3.2", draftModel: "llama3.2" },
  },
  probe: null,
  canStoreKey: true,
};

const CHECKING = "Checking for a model…";
/* No model on this computer: the control says and offers nothing. */
const NO_MODEL = "";

/* The engine behind the bridge: down while it starts (the shell has nothing to hand the request to), then serving. */
let up = false;
let reads = 0;

beforeEach(() => {
  vi.useFakeTimers();
  up = false;
  reads = 0;
  host.__TAURI_INTERNALS__ = {
    transformCallback: () => 1,
    invoke: async (command, payload) => {
      if (command !== "engine_request") return null;
      const url = String(payload?.url ?? "");
      if (url === "/local/ai") {
        reads++;
        if (!up) throw new Error("the local engine is not running");
        return encode(200, JSON.stringify(UNSET));
      }
      return encode(200, JSON.stringify({ items: [] }));
    },
  };
});

let root: Root | null = null;
let mount: HTMLElement | null = null;

afterEach(async () => {
  if (root) await act(async () => { root!.unmount(); });
  mount?.remove();
  root = null;
  mount = null;
  delete host.__TAURI_INTERNALS__;
  vi.useRealTimers();
});

/** The Screener's suggest control over the gate's answer, as the standalone door draws it. */
function Screener({ serving }: { serving: boolean }) {
  const [ai] = useLocalAiStatus("local", serving);
  return h(LocalSuggest, {
    permission: { known: true, grant: () => 1 },
    senders: ["s0@example.test", "s1@example.test"],
    absorb: () => {},
    ai,
    onConfigure: () => {},
  });
}

async function pass(ms: number): Promise<void> {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

async function draw(serving: boolean): Promise<HTMLElement> {
  if (!mount) {
    mount = document.createElement("div");
    document.body.appendChild(mount);
    root = createRoot(mount);
  }
  await act(async () => {
    root!.render(h(DesktopTestLocale, { timeZone: "Europe/Zurich" },
      h(ThemeProvider, { storageKey: "ohmail.theme" }, h(Screener, { serving }))));
  });
  await pass(0);
  return mount;
}

const allRetries = AI_STATUS_RETRY_MS.reduce((a, b) => a + b, 0);

describe("the Screener's model line after first setup on this computer", () => {
  it("asks again once the engine serves", async () => {
    const el = await draw(false);
    expect(el.textContent, "the premise: the engine was still starting").toContain(CHECKING);
    await pass(allRetries);
    expect(el.textContent).toContain(CHECKING);
    up = true;
    await draw(true);
    expect(el.textContent).toBe(NO_MODEL);
    expect(el.textContent).not.toContain(CHECKING);
  });

  it("asks again shortly after a read that found nothing, and stops after a few", async () => {
    const el = await draw(true);
    expect(el.textContent).toContain(CHECKING);
    expect(reads).toBe(1);
    await pass(AI_STATUS_RETRY_MS[0]!);
    expect(reads).toBe(2);
    up = true;
    await pass(AI_STATUS_RETRY_MS[1]!);
    expect(el.textContent).toBe(NO_MODEL);
    const landed = reads;
    await pass(60 * 60_000);
    expect(reads, "a read that landed is not asked again").toBe(landed);
  });

  it("asks a bounded number of times while the engine cannot answer", async () => {
    const el = await draw(true);
    await pass(60 * 60_000);
    expect(reads).toBe(1 + AI_STATUS_RETRY_MS.length);
    expect(el.textContent).toContain(CHECKING);
  });

  it("asks once more when the window comes back into focus", async () => {
    const el = await draw(true);
    await pass(allRetries);
    const before = reads;
    up = true;
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await pass(0);
    expect(reads).toBe(before + 1);
    expect(el.textContent).toBe(NO_MODEL);
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await pass(0);
    expect(reads, "once known, a focus asks nothing").toBe(before + 1);
  });
});
