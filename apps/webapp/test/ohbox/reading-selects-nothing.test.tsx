/** @vitest-environment jsdom */
/**
 * THE EXTEND CHORDS BELONG TO THE LIST: while the keys are in the open letter, Shift with an arrow (or
 * with j and k) selects no row and the letter stays open — the browser keeps the press for text
 * selection. With the keys in the list the same chord still walks the range.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { NextIntlClientProvider } from "next-intl";
import { ThemeProvider, ToastHost } from "@ohmail/ui";
import en from "../../messages/en.json";
import { openRow, ohboxRows } from "./_finders.js";

// See `sync-liveness-shell.test.ts` for why React is published as a global.
(globalThis as unknown as { React: unknown }).React = React;
process.env.NEXT_PUBLIC_API_BASE = "/api";
(globalThis as unknown as { CSS: { escape: (s: string) => string } }).CSS ??= {
  escape: (v: string) => String(v).replace(/["\\]/g, "\\$&"),
};

const h = React.createElement;
const act = (React as unknown as { act: (cb: () => Promise<void> | void) => Promise<void> }).act;
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement | null = null;

async function unmount(): Promise<void> {
  if (root) await act(async () => { root!.unmount(); });
  host?.remove();
  root = null;
  host = null;
}

/** The demo shell, desktop cut, with the cursor on the first row and its letter open. */
async function mountShell(): Promise<void> {
  await unmount();
  const { MailShell: AppShell } = await import("../_mail-shell.js");
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      h(NextIntlClientProvider, {
        locale: "en", messages: en, timeZone: "UTC", now: new Date("2026-08-02T09:00:00.000Z"),
        children: h(ThemeProvider, {
          storageKey: null,
          children: h(ToastHost, { children: h(AppShell, { demo: true }) }),
        }),
      }),
    );
  });
  await vi.waitFor(() => expect(ohboxRows(host!).length).toBeGreaterThan(0));
  await key("j");
}

/**
 * THE ADDRESS AS A BROWSER ANNOUNCES IT, as the sister selection test says: a press that moved the
 * address announces the frame's `hashchange` on a task this file's clock never runs, so it is
 * announced here, a frame later.
 */
let heardHash = "";
const hearAddress = async (): Promise<void> => {
  if (window.location.hash === heardHash) return;
  heardHash = window.location.hash;
  await act(async () => { window.dispatchEvent(new HashChangeEvent("hashchange")); });
};

const key = async (k: string, init: KeyboardEventInit = {}): Promise<void> => {
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...init }));
  });
  await hearAddress();
};

/** A chord pressed with the keys inside the open letter, kept so the test can read whether it was taken. */
const inLetter = async (k: string, init: KeyboardEventInit): Promise<KeyboardEvent> => {
  const reader = host!.querySelector("section.fr-reading");
  expect(reader, "no reading column stands").not.toBeNull();
  const inside = document.createElement("button");
  reader!.appendChild(inside);
  try {
    inside.focus();
    const event = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...init });
    await act(async () => { inside.dispatchEvent(event); });
    await hearAddress();
    return event;
  } finally {
    inside.remove();
  }
};

const picked = (): HTMLElement[] => ohboxRows(host!).filter((r) => r.hasAttribute("data-picked"));

beforeEach(() => {
  window.location.hash = "";
  heardHash = "";
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1024 });
  (window as unknown as { matchMedia: (q: string) => MediaQueryList }).matchMedia = (query: string) =>
    ({
      matches: false, media: query, onchange: null,
      addListener() {}, removeListener() {},
      addEventListener() {}, removeEventListener() {},
      dispatchEvent() { return false; },
    }) as unknown as MediaQueryList;
  const el = Element.prototype as unknown as Record<string, () => void>;
  el.scrollIntoView = () => {};
  el.scrollTo = () => {};
  (globalThis as Record<string, unknown>).IntersectionObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
    takeRecords(): [] { return []; }
  };
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(async () => {
  await unmount();
  delete (globalThis as Record<string, unknown>).IntersectionObserver;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("the extend chords with the keys in the letter", () => {
  it("Shift and Down picks no row and keeps the letter open", async () => {
    await mountShell();
    const open = openRow(host!)!.dataset.id;
    const event = await inLetter("ArrowDown", { shiftKey: true });
    expect(picked(), "⇧↓ in the reading pane picked a list row").toHaveLength(0);
    expect(openRow(host!)!.dataset.id, "⇧↓ in the reading pane swapped the open letter").toBe(open);
    expect(event.defaultPrevented, "the key was taken from the letter's own text selection").toBe(false);
  });

  it("Shift and k picks no row and keeps the letter open", async () => {
    await mountShell();
    // A second row under the cursor, so Shift and k has somewhere to walk up to.
    await key("j");
    const open = openRow(host!)!.dataset.id;
    const event = await inLetter("k", { shiftKey: true });
    expect(picked(), "⇧k in the reading pane picked a list row").toHaveLength(0);
    expect(openRow(host!)!.dataset.id, "⇧k in the reading pane swapped the open letter").toBe(open);
    expect(event.defaultPrevented, "the key was taken from the letter's own text selection").toBe(false);
  });

  it("walking the list leaves the keys in the list, past a letter that is being answered too", async () => {
    await mountShell();
    for (let row = 1; row < Math.min(6, ohboxRows(host!).length); row++) {
      await key("j");
      await act(async () => { await new Promise((done) => setTimeout(done, 60)); });
      expect(document.activeElement?.closest(".fr-reading") ?? null, `row ${row + 1} took the keys into the letter`).toBeNull();
    }
    await key("ArrowUp", { shiftKey: true });
    expect(picked()).toHaveLength(2);
  });

  it("Shift and Down with the keys in the list still picks the pair", async () => {
    await mountShell();
    await key("ArrowDown", { shiftKey: true });
    expect(picked(), "⇧↓ with the keys in the list did not pick").toHaveLength(2);
  });
});