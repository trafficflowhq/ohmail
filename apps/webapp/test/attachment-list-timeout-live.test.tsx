/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { OhmailEngine, threadOf, PART_REASK_DELAYS_MS } from "@ohmail/client-engine";
import { HttpAdapter } from "@ohmail/client-engine";
import { ReaderFilesFixture } from "./fixtures/reader-files";
import { useMessageAttachments } from "@ohmail/app-logic/reader/attachments";

/**
 * ═══ GAP THE SCREEN A HUNG READ DRAWS ════════════════════════════════════════════════
 *
 * An earlier change gave the LIST a state and made a refusal say so. A request that never answers is not a
 * refusal: nothing rejects, nothing carries a status, and the engine's outcome stays
 * `{state: "loading"}` — which `AttachmentStrip` renders as `null`, on purpose, because the read
 * is one indexed row and a skeleton on every message open would be noise. So the honest choice
 * for a fast read is the silent one for a hung read, and there is nothing in between.
 *
 * This file drives the REAL path — a real `HttpAdapter` over a `fetch` that never settles, a real
 * `OhmailEngine`, the real hook, the real component, wired the way `MessagePane` wires them. The
 * bound lives in the adapter (it is the only layer that can abort), so a fake `listAttachments`
 * would prove nothing here: it would hang after the fix exactly as it hangs before it.
 *
 * The engine half is `packages/client-engine/test/attachments-list-timeout.at8.test.ts`.
 */

(globalThis as unknown as { React: unknown }).React = React;
const h = React.createElement;
const act = (React as unknown as { act: (cb: () => Promise<void> | void) => Promise<void> }).act;
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Longer than any bound the client argues for, and far longer than a person waits. */
const A_LONG_TIME_MS = 10 * 60_000;

let root: Root | null = null;
let host: HTMLDivElement | null = null;

async function render(element: React.ReactElement): Promise<void> {
  if (root) await act(async () => root!.unmount());
  host?.remove();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(element));
}

/** Advance the fake clock inside `act`, so the engine's notify lands as a render. */
async function waitMs(ms: number): Promise<void> {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  host?.remove();
  root = null;
  host = null;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const row = (): HTMLElement | null => host!.querySelector<HTMLElement>(".oh-warnrow-warn");
const retry = (): HTMLButtonElement | null => host!.querySelector<HTMLButtonElement>(".oh-warnrow button");

/** `MessagePane`'s own wiring, copied verbatim — the same harness the test uses. */
function Harness({ engine, messageId }: { engine: OhmailEngine; messageId: string }) {
  const attachments = useMessageAttachments(engine, null, { shell: "none", conversationOf: (id: string) => threadOf(engine.read(), id), onDownloadAllFailed: () => {} });
  return attachments ? h(ReaderFilesFixture, { files: attachments, messageId }) : null;
}

function engineOver(fetchImpl: (url: string, init?: RequestInit) => Promise<Response>): OhmailEngine {
  return new OhmailEngine({ adapter: new HttpAdapter({ baseUrl: "/api", fetch: fetchImpl }) });
}

const ONE_FILE = {
  id: "a1", filename: "invoice.pdf", contentType: "application/pdf",
  sizeBytes: 2_300_000, inline: false, messageId: "m1",
};

const listOf = (items: Array<Record<string, unknown>>): Response =>
  new Response(JSON.stringify({ items }), { status: 200, headers: { "content-type": "application/json" } });

/** The engine asks a silent list again by itself: every step of that, until it says the list did not come. */
async function askedToTheEnd(engine: OhmailEngine): Promise<void> {
  for (const wait of PART_REASK_DELAYS_MS) {
    await waitMs(wait);
    await act(async () => engine.reaskDueParts());
    await waitMs(12_000);
  }
}

describe("a request that never answers stops rendering as nothing", () => {
  it("THE DEFECT: ten minutes of no answer drew an empty message, paperclip and all", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const engine = engineOver(() => new Promise<Response>(() => {}));
    await render(h(Harness, { engine, messageId: "m1" }));

    // The first ask is silent by design: one indexed row is not a wait to show.
    expect(host!.textContent).toBe("");

    await waitMs(A_LONG_TIME_MS);

    expect(
      row(),
      "ten minutes with no answer still rendered nothing at all",
    ).not.toBeNull();
  });


  it("the row carries Try again — a timeout is exactly the case where asking again is the advice", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    let call = 0;
    const engine = engineOver(() => {
      call += 1;
      if (call <= 1 + PART_REASK_DELAYS_MS.length) return new Promise<Response>(() => {});
      return Promise.resolve(listOf([ONE_FILE]));
    });
    await render(h(Harness, { engine, messageId: "m1" }));
    await waitMs(12_000);
    // Asked again by itself first: until that is spent the button is there and does nothing yet.
    expect(row()!.textContent).toContain("Looking again…");
    expect(retry()!.getAttribute("aria-busy")).toBe("true");
    await askedToTheEnd(engine);
    expect(retry()!.getAttribute("aria-busy")).toBeNull();

    expect(retry(), "the timeout landed in an UNRETRYABLE state and stranded the user").not.toBeNull();

    await act(async () => retry()!.click());
    await waitMs(0);

    expect(call, "the retry never reached the wire").toBe(2 + PART_REASK_DELAYS_MS.length);
    expect(row(), "the failure row survived a successful re-ask").toBeNull();
    expect(host!.querySelector(".oh-file-title")!.textContent).toBe("invoice.pdf");
  });

  it("no anonymous spinner appears while the first ask is running — the strip's own rule", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const engine = engineOver(() => new Promise<Response>(() => {}));
    await render(h(Harness, { engine, messageId: "m1" }));

    // Halfway through the bound. The component's design rejects a spinner over this wait: the
    // bytes come from IMAP on demand, so waits are NAMED. Nothing may appear until there is
    // something true to say.
    await waitMs(6_000);
    expect(host!.querySelector('[aria-busy="true"]'), "an unnamed spinner appeared over the first ask").toBeNull();
    expect(host!.textContent).toBe("");
  });

  it("a list that answers in time is unaffected, and no late deadline blanks it", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const engine = engineOver(async () => listOf([ONE_FILE]));
    await render(h(Harness, { engine, messageId: "m1" }));
    await waitMs(0);

    expect(host!.querySelector(".oh-file-title")!.textContent).toBe("invoice.pdf");

    await waitMs(A_LONG_TIME_MS);
    expect(host!.querySelector(".oh-file-title"), "a late timer overwrote a good list with a failure").not.toBeNull();
    expect(row()).toBeNull();
  });
});
