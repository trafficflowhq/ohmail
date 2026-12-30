/** @vitest-environment jsdom */
/**
 * A forward whose list of files could not be read on this device: nothing is taken off, so the server sends every
 * file, and the form says so. A letter that carries no file says nothing.
 */
import type { EngineMessage, EngineMutation } from "@ohmail/wire";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { NextIntlClientProvider } from "next-intl";
import { ThemeProvider, ToastHost } from "@ohmail/ui";
import { MemoryMirrorStore, MutationRejectedError, OhmailEngine, mutationEffects, type SyncChange } from "@ohmail/client-engine";
import messages from "../messages/en.json";

(globalThis as unknown as { React: unknown }).React = React;
process.env.NEXT_PUBLIC_API_BASE = "/api";

const h = React.createElement;
const act = (React as unknown as { act: (cb: () => Promise<void> | void) => Promise<void> }).act;
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLDivElement | null = null;

function setViewport(): void {
  (window as unknown as { matchMedia: (q: string) => MediaQueryList }).matchMedia = (query: string) =>
    ({
      matches: false, media: query, onchange: null,
      addListener() {}, removeListener() {},
      addEventListener() {}, removeEventListener() {},
      dispatchEvent() { return false; },
    }) as unknown as MediaQueryList;
  Element.prototype.animate ??= (() => ({ cancel() {}, finished: Promise.resolve() })) as unknown as Element["animate"];
  Element.prototype.scrollIntoView ??= () => {};
}

async function unmount(): Promise<void> {
  if (root) await act(async () => { root!.unmount(); });
  host?.remove();
  root = null;
  host = null;
  window.location.hash = "";
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) {
    await act(async () => { await new Promise((r) => { setTimeout(r, 0); }); });
  }
};

beforeAll(async () => {
  await import("./_mail-shell.js");
  await import("@ohmail/ui");
}, 120_000);

const waitUntil = async (cond: () => boolean): Promise<boolean> => {
  const until = Date.now() + 10_000;
  while (Date.now() < until) {
    if (cond()) return true;
    await act(async () => { await new Promise((r) => { setTimeout(r, 0); }); });
  }
  return cond();
};

const OPEN = '[role="region"][aria-label="Open message"]';
const forwardSheet = (): HTMLElement | null => host!.querySelector<HTMLElement>(`${OPEN} section[aria-label="Forward"]`);
const panelVerb = (name: string): HTMLButtonElement | undefined =>
  [...host!.querySelectorAll<HTMLButtonElement>(`${OPEN} [role="toolbar"][aria-label="Actions"] button`)]
    .find((b) => b.getAttribute("aria-label") === name || buttonLabel(b) === name);

const buttonLabel = (b: HTMLElement): string => {
  const kbd = b.querySelector("kbd")?.textContent ?? "";
  return (b.textContent ?? "").replace(kbd, "").trim();
};

/** A letter's own menu (today's ⋯): its button "Message", then the item by its words. */
async function pressMenuItem(panel: HTMLElement, label: string): Promise<void> {
  const more = panel.querySelector<HTMLElement>('button[aria-label="Message"]');
  expect(more, "the panel's ⋯ trigger").toBeTruthy();
  await act(async () => { more!.click(); });
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    .find((b) => b.textContent?.trim() === label);
  expect(item, `a ⋯ item reading "${label}"`).toBeTruthy();
  await act(async () => { item!.click(); });
  await settle();
  const { settleEditor } = await import("./_first-paint.js");
  await settleEditor();
}

async function typeTo(s: HTMLElement, text: string): Promise<void> {
  const toInput = s.querySelector<HTMLInputElement>('[role="combobox"][aria-label="To"]')!;
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    set.call(toInput, text);
    toInput.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

afterEach(async () => {
  await unmount();
});

const FNOW = new Date("2026-09-16T09:00:00.000Z");
let sent: EngineMutation[] = [];
let seq = 0;

const letter = {
  id: "m1", accountId: "a1", mailboxId: "mb1", threadId: "t-m1", folder: "INBOX", subject: "Rechnung",
  from: { address: "buchhandlung@example.invalid", name: "Buchhandlung" }, to: [{ address: "me@example.invalid", name: "Me" }],
  cc: [], date: "2026-09-16T08:29:00.000Z", unread: false, hasAttachments: true, attachmentCount: 1,
  updatedAt: "2026-09-16T08:29:00.000Z",
  labels: [], snippet: "Rechnung", messageIdHeader: null, triage: null, remoteContent: "none",
  sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
} as unknown as EngineMessage;

/** The shell over a server that refuses the list of files. */
async function mountRefusingShell(over: Partial<EngineMessage> = {}): Promise<void> {
  const fwdMsg = { ...letter, ...over };
  await unmount();
  setViewport();
  window.location.hash = "#/ohbox";
  (globalThis as Record<string, unknown>).CSS = { escape: (s: string) => s };
  const el = Element.prototype as unknown as Record<string, () => void>;
  el.scrollIntoView = () => {};
  el.scrollTo = () => {};
  (globalThis as Record<string, unknown>).IntersectionObserver = class {
    observe(): void {} unobserve(): void {} disconnect(): void {} takeRecords(): [] { return []; }
  };
  sent = [];
  seq = 0;
  const s = new MemoryMirrorStore();
  await s.load();
  await s.applyChanges([
    { type: "message", op: "create", id: fwdMsg.id, seq: ++seq, updatedAt: fwdMsg.updatedAt, entity: fwdMsg },
    { type: "rule", op: "create", id: "r-m1", seq: ++seq, updatedAt: fwdMsg.updatedAt, entity: {
      id: "r-m1", kind: "sender", match: fwdMsg.from.address, destination: "INBOX", enabled: true,
      createdAt: "2026-09-01T00:00:00.000Z",
    } },
  ] as SyncChange[]);
  const engine = new OhmailEngine({
    store: s, now: () => FNOW,
    adapter: {
      sync: async () => ({
        changes: { creates: [], updates: [], moves: [], deletes: [] }, cursor: s.getCursor(), hasMore: false, serverTime: FNOW.toISOString(),
      }),
      mutate: async (m: EngineMutation) => {
        sent.push(m);
        const changes = mutationEffects(s, m, { now: () => FNOW, uuid: () => `id-${++seq}` })
          .map((e) => ({ type: e.type, op: e.entity === null ? "delete" : "update", id: e.id, seq: ++seq, updatedAt: FNOW.toISOString(), entity: e.entity })) as SyncChange[];
        await s.applyChanges(changes);
        return { changes, seq: null, ...(m.kind === "mail_send" ? { providerMessageId: "<fwd@example.invalid>" } : {}) };
      },
      fetchBody: async () => ({ text: "body", html: null, loadedRemoteContent: false, unsubscribe: "no_header", unsubscribeUrl: null }),
      // Not retryable, so the list ends as unread instead of being asked for again.
      listAttachments: async () => {
        throw new MutationRejectedError("The list could not be read.", { status: 400, retryable: false });
      },
      fetchAttachment: async () => new Blob(["x"]),
      forwardPartsAnnounced: async () => true,
    },
  } as never);
  const { MailShell: AppShell } = await import("./_mail-shell.js");
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(h(NextIntlClientProvider, {
      locale: "en", messages, timeZone: "UTC", now: FNOW,
      children: h(ThemeProvider, { storageKey: null, children: h(ToastHost, { children: h(AppShell as never, {
        demo: false, engine,
        consentTransport: {
          foldersStorable: true,
          state: async () => ({ seedConfirmedAt: "2026-09-01T00:00:00.000Z", screeningResetAt: null, dormancyDays: 90, foldersEnabledAt: "2026-09-01T00:00:00.000Z" }),
        },
        mailboxFacts: async () => [{
          id: "mb1", address: "me@example.invalid", status: "connected", errorCode: null, disabledReason: null,
          syncBlockedReason: null, syncBlockedSince: null, lastSyncAt: "2026-09-16T08:59:00.000Z", createdAt: "2026-09-01T00:00:00.000Z",
          organizerRole: "organizer", organizedBy: null, organizeConsentedAt: "2026-09-01T00:00:00.000Z",
        }],
      } as never) }) }),
    }));
  });
  const rowOf = (): HTMLElement | null =>
    host!.querySelector<HTMLElement>(`section[aria-label="Messages"] .oh-row[data-id="m1"]`);
  expect(await waitUntil(() => rowOf() !== null), "m1 in the Ohbox").toBe(true);
  await act(async () => {
    rowOf()!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    rowOf()!.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    rowOf()!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await settle();
  expect(await waitUntil(() => host!.querySelector(`${OPEN} article`) !== null), "m1 opened").toBe(true);
}

const openPanel = (): HTMLElement => {
  const p = [...host!.querySelectorAll<HTMLElement>(`${OPEN} article`)]
    .filter((a) => a.closest("[data-outgoing]") === null).at(-1) ?? null;
  expect(p, "an open message in the reading column").toBeTruthy();
  return p!;
};

const GOES = "The message's files go with it.";

describe("a forward whose list of files could not be read here", () => {
  it("says that every file goes, and sends every file", async () => {
    await mountRefusingShell();
    await pressMenuItem(openPanel(), "Forward");
    const dock = forwardSheet()!;
    await typeTo(dock, "accountant@example.net, ");
    await settle();
    expect(await waitUntil(() => dock.textContent?.includes(GOES) === true), "the files are named").toBe(true);
    await act(async () => { panelVerb("Send")!.click(); });
    await settle();
    const m = sent.find((x): x is Extract<EngineMutation, { kind: "mail_send" }> => x.kind === "mail_send");
    expect(m?.forwardOf).toBe("m1");
    expect(m, "no list goes, so the server takes every file").not.toHaveProperty("forwardParts");
  });

  it("says nothing about files for a letter without one", async () => {
    await mountRefusingShell({ hasAttachments: false, attachmentCount: 0 });
    await pressMenuItem(openPanel(), "Forward");
    const dock = forwardSheet()!;
    await typeTo(dock, "accountant@example.net, ");
    await settle();
    await settle();
    expect(dock.textContent).not.toContain(GOES);
  });
});
