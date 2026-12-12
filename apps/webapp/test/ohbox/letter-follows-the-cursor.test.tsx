/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { NextIntlClientProvider } from "next-intl";
import { OhmailEngine } from "@ohmail/client-engine";
import { ThemeProvider, ToastHost } from "@ohmail/ui";
import messages from "../../messages/en.json";
import { cursorRow, letterShown, ohboxRows, openRow, openSubject } from "./_finders.js";

/**
 * THE LIST FIRST, THE LETTER AFTER, UNDER REACT'S OWN SCHEDULER. A key that walks the Ohbox moves the list's cursor
 * and its open row while the letter it leaves still stands; the next letter comes up with its head first and its text
 * after. Every other test of the shell runs inside `act`, which flushes all of React's work at once and so cannot tell
 * one commit from the next: this one mounts the shell with no act around it and the browser's own clock, and reads
 * the page after every commit (a mutation observer's callback runs once a commit's task is done).
 *
 * Mutations watched red: the reading column drawn in the press's own render (the open row and the new letter always
 * arrive in one commit); the letter's text drawn in the commit that opens it (its head never stands alone).
 */

(globalThis as unknown as { React: unknown }).React = React;
process.env.NEXT_PUBLIC_API_BASE = "/api";
(globalThis as unknown as { CSS: { escape: (s: string) => string } }).CSS ??= {
  escape: (v: string) => String(v).replace(/["\\]/g, "\\$&"),
};
Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
/* No act: React schedules its own work, as in a browser. */
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = false;

const h = React.createElement;
let root: Root | null = null;
let host: HTMLDivElement | null = null;

beforeEach(() => {
  const proto = Element.prototype as unknown as Record<string, () => void>;
  proto.scrollIntoView = () => {};
  proto.scrollTo = () => {};
  (window as unknown as { matchMedia: (q: string) => MediaQueryList }).matchMedia = (query: string) =>
    ({
      matches: false, media: query, onchange: null,
      addListener() {}, removeListener() {},
      addEventListener() {}, removeEventListener() {},
      dispatchEvent() { return false; },
    }) as unknown as MediaQueryList;
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 });
  window.location.hash = "#/ohbox";
});

afterEach(async () => {
  root?.unmount();
  host?.remove();
  root = null;
  host = null;
  await new Promise((done) => setTimeout(done, 0));
});

interface Seen {
  /** The list's open row. */
  readonly open: string | undefined;
  /** The subject the reading column's head says. */
  readonly subject: string;
  /** The open letter's text stands in its block. */
  readonly text: boolean;
}

/** What the page shows now: the open row, the reader's subject, and whether the letter's text stands. */
function seen(): Seen {
  const open = openRow(document)?.dataset.id;
  const shown = open === undefined ? null : letterShown(document, open);
  const block = shown?.querySelector("[data-read-body]");
  return { open, subject: openSubject(document), text: block !== null && block !== undefined && block.childElementCount > 0 };
}

async function mountMail() {
  const { MailShell } = await import("../_mail-shell.js");
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  root.render(
    h(NextIntlClientProvider, {
      locale: "en", messages, timeZone: "UTC", now: new Date(Date.UTC(2026, 7, 2, 9)),
      children: h(ThemeProvider, {
        storageKey: null,
        children: h(ToastHost, { children: h(MailShell, { demo: true }) }),
      }),
    }),
  );
}

describe("a key on the Ohbox's list", () => {
  it("moves the list first, then draws the letter's head, then its text", async () => {
    await mountMail();
    await vi.waitFor(() => expect(ohboxRows(host!).length).toBeGreaterThan(2), { timeout: 20_000 });
    /* The first row opened and its letter drawn whole. */
    ohboxRows(host!)[0]!.click();
    await vi.waitFor(() => expect(seen().text).toBe(true), { timeout: 10_000 });
    const before = seen();
    const next = ohboxRows(host!)[1]!.dataset.id!;
    expect(before.open).not.toBe(next);

    const commits: Seen[] = [];
    const watch = new MutationObserver(() => commits.push(seen()));
    watch.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
    (document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
    await vi.waitFor(
      () => {
        const now = seen();
        expect(now.open).toBe(next);
        expect(now.text).toBe(true);
        expect(now.subject).not.toBe(before.subject);
      },
      { timeout: 10_000 },
    );
    watch.disconnect();
    expect(cursorRow(host!)?.dataset.id).toBe(next);

    const listFirst = commits.findIndex((c) => c.open === next && c.subject === before.subject);
    const headFirst = commits.findIndex((c) => c.open === next && c.subject !== before.subject && !c.text);
    const whole = commits.findIndex((c) => c.open === next && c.subject !== before.subject && c.text);
    expect(listFirst, "the list's open row and the next letter came up in one commit").toBeGreaterThanOrEqual(0);
    expect(headFirst, "the next letter's head never stood without its text").toBeGreaterThan(listFirst);
    expect(whole).toBeGreaterThan(headFirst);
  }, 60_000);

  it("forwards the highlighted letter when the reader is still on the previous one", async () => {
    await mountMail();
    await vi.waitFor(() => expect(ohboxRows(host!).length).toBeGreaterThan(2), { timeout: 20_000 });
    const [first, next] = ohboxRows(host!);
    const subject = next!.querySelector(".oh-row-subject")!.textContent!.trim();
    first!.click();
    await vi.waitFor(() => expect(seen().text).toBe(true), { timeout: 10_000 });
    const before = seen();
    first!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    await Promise.resolve();
    expect(openRow(host!)?.dataset.id).toBe(next!.dataset.id);
    expect(openSubject(host!)).toBe(before.subject);
    expect(subject).not.toBe(before.subject);

    (document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent("keydown", { key: "F", shiftKey: true, bubbles: true, cancelable: true }),
    );
    await vi.waitFor(() => {
      const editor = host!.querySelector('[aria-label="Forward body"]');
      expect(editor?.closest("[data-read-column]")?.getAttribute("data-read-column")).toBe(next!.dataset.id);
    }, { timeout: 3_000 });
  }, 60_000);

  it("reads ahead the letters beside the cursor once it has moved", async () => {
    const ahead = vi.spyOn(OhmailEngine.prototype, "bodiesAhead");
    await mountMail();
    await vi.waitFor(() => expect(ohboxRows(host!).length).toBeGreaterThan(3), { timeout: 20_000 });
    const rows = ohboxRows(host!).map((row) => row.dataset.id!);
    rows.length = 4;
    ohboxRows(host!)[0]!.click();
    await vi.waitFor(() => expect(ahead).toHaveBeenCalledWith(rows.slice(1)), { timeout: 10_000 });
  }, 60_000);
});
