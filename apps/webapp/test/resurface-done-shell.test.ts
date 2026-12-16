/** @vitest-environment jsdom */
import type { EngineMutation } from "@ohmail/wire";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { NextIntlClientProvider } from "next-intl";
import { FixturesAdapter } from "@ohmail/testing/adapter";
import { ThemeProvider, ToastHost } from "@ohmail/ui";
import messages from "../messages/en.json";
import { barVerb, cursorRow, menuItem, ohboxRows } from "./ohbox/_finders.js";

/**
 * "DONE" ON A RESURFACE, DRIVEN THROUGH THE SHELL — what the verb puts on the wire.
 *
 * `ohbox-resurface-done.test.tsx` pins where the control renders and that it dispatches
 * `resurface_done`. This counts what the SHELL does with that dispatch, at the adapter, because
 * both failure shapes are silent there:
 *
 *   · `onMessageAction`'s switch ends in a `default` that parses anything unrecognised as
 *     `move:<view>` — a missing case is a no-op, not an error (the `resurface_now` lesson);
 *   · the release must be THE EXISTING deliberate `mark_seen` — no `via`, and for a PINNED
 *     message NO `triage_set` beside it. A `triage_set: none` on a pinned row would be a second
 *     writer of the fact the server's `spendResurface` already writes inside the read's own
 *     transaction; a `via` would make the release a glance, which the engine drops for pins.
 *
 * And the choreography the release buys is asserted on the same mount: the pin is spent
 * first-frame (the control disappears with it), and after the slide the row stands FIRST under
 * "Earlier" (2026-12-07): the letter came back and was dealt with just now, so Earlier places it
 * by that moment, not by the day it arrived. The toast says so, and its Undo puts the letter back
 * under Resurfaced. The row pinned is NOT the newest of Earlier, so the top and the arrival slot
 * are different answers.
 */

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
let host: HTMLDivElement | null = null;
let sent: EngineMutation[] = [];

function setViewport(): void {
  (window as unknown as { matchMedia: (q: string) => MediaQueryList }).matchMedia = (query: string) =>
    ({
      matches: false, media: query, onchange: null,
      addListener() {}, removeListener() {},
      addEventListener() {}, removeEventListener() {},
      dispatchEvent() { return false; },
    }) as unknown as MediaQueryList;
}

async function unmount(): Promise<void> {
  if (root) await act(async () => { root!.unmount(); });
  host?.remove();
  root = null;
  host = null;
}

async function mountShell(): Promise<void> {
  await unmount();
  const { MailShell } = await import("./_mail-shell.js");
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      h(NextIntlClientProvider, {
        locale: "en", messages, timeZone: "UTC", now: new Date("2026-08-02T09:00:00.000Z"),
        children: h(ThemeProvider, {
          storageKey: null,
          children: h(ToastHost, { children: h(MailShell, { demo: true }) }),
        }),
      }),
    );
  });
  for (let i = 0; i < 8; i++) await act(async () => { await Promise.resolve(); });
  // The first fixture row restores a draft. Open the next row's mail actions.
  await key("j");
  await key("j");
}

/**
 * THE ADDRESS AS A BROWSER ANNOUNCES IT. At the seated Ohbox the selection is the address, and the frame hears a move
 * of it by its `hashchange`; jsdom queues that event on a task this file's fake clock never runs (the reason this file
 * already announces a link by hand). A press that moved the address announces it here, as the browser does a frame
 * later.
 */
let heardHash = "";
const hearAddress = async (): Promise<void> => {
  if (window.location.hash === heardHash) return;
  heardHash = window.location.hash;
  await act(async () => { window.dispatchEvent(new HashChangeEvent("hashchange")); });
};

const key = async (k: string): Promise<void> => {
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
  });
  await hearAddress();
};

const click = async (el: Element | null | undefined): Promise<void> => {
  expect(el, "nothing to click").toBeTruthy();
  await act(async () => {
    el!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
  await hearAddress();
};

/** A control of today's bar, in a pile's own reading column, by the START of its label — labels carry keycaps. */
const todaysVerb = (label: string): HTMLButtonElement | undefined =>
  [...host!.querySelectorAll<HTMLButtonElement>(".abar button")]
    .find((b) => (b.textContent ?? "").trim().startsWith(label));
/**
 * A verb of the open letter, where the place on screen draws it: at the seated Ohbox on the letter's action panel, or
 * in the menu a verb of the panel opened (Resurface's horizons); in a pile of today's, on today's bar.
 */
const barButton = (label: string): HTMLElement | undefined =>
  barVerb(host!, label) ?? menuItem(label) ?? todaysVerb(label);

async function openResurface(): Promise<void> {
  const filing = barVerb(host!, "Later, Park, Resurface");
  const direct = barVerb(host!, "Resurface");
  if (filing && !filing.hidden) {
    await click(filing);
    await click(menuItem("Resurface"));
  } else if (direct && !direct.hidden) {
    await click(direct);
  } else {
    await click(barVerb(host!, "More"));
    await click(menuItem("Resurface"));
  }
}

const kinds = (kind: string) => sent.filter((m) => m.kind === kind);
/** The Done a pinned row offers beside it: today's piles stand `.rsf-done` there, the Ohbox's row its quick verb in
 *  its slot, named Done. */
const doneBeside = (rowEl: Element | null | undefined): HTMLButtonElement | null => {
  const slot = rowEl?.parentElement;
  if (!slot) return null;
  return slot.querySelector<HTMLButtonElement>(".rsf-done") ??
    (slot.getAttribute("role") !== "list"
      ? [...slot.querySelectorAll<HTMLButtonElement>("button")].find((b) => (b.textContent ?? "").trim() === "Done") ?? null
      : null);
};
/** The Done the row of a letter still offers beside it, wherever the row stands (the new list's other rows offer
 *  their own quick Done, so the spent pin's row is read by its letter). */
const doneBesideRowOf = (id: string): HTMLButtonElement | null =>
  doneBeside(host!.querySelector(`:is(.row, .oh-row[data-listing])[data-id="${id}"]`));

/** What the toasts say, and the one that says `needle` — the report region, never the page. */
const toastTexts = (): string[] =>
  [...document.querySelectorAll('[role="status"]')].map((n) => (n.textContent ?? "").trim()).filter(Boolean);
const toastSaying = (needle: string): HTMLElement | null =>
  [...document.querySelectorAll<HTMLElement>('[role="status"]')].find((n) => (n.textContent ?? "").includes(needle)) ?? null;

/** The ids rendered in a labelled listbox, top to bottom. */
function idsInGroup(label: string): string[] {
  const box = host!.querySelector(`[role=list][aria-label="${label}"]`);
  if (!box) return [];
  return [...box.querySelectorAll(":is(.row, .oh-row[data-listing])[data-id]")].map((r) => (r as HTMLElement).dataset.id!);
}

/**
 * Put the cursor on Earlier's SECOND row — older than the first, so "the top" and "its arrival
 * slot" differ — and return Earlier as it stood.
 */
async function cursorOnOlderEarlierRow(): Promise<string[]> {
  const before = idsInGroup("Earlier");
  expect(before.length, "the demo's Earlier needs two rows").toBeGreaterThan(1);
  await click(host!.querySelector(`[role=list][aria-label="Earlier"] :is(.row, .oh-row[data-listing])[data-id="${before[1]}"]`));
  expect(cursorRow(host!)?.dataset.id).toBe(before[1]);
  return before;
}

/** Pin the message under the cursor via the chooser, and return its id. */
async function pinSelected(): Promise<string> {
  const id = cursorRow(host!)?.dataset.id;
  expect(id, "no row under the cursor").toBeTruthy();
  await key("Enter");
  await openResurface();
  await click(barButton("Now"));
  expect(idsInGroup("Resurfaced")).toContain(id!);
  return id!;
}

beforeEach(() => {
  vi.useFakeTimers();
  setViewport();
  window.location.hash = "#/ohbox";
  heardHash = "";
  sent = [];
  // Counted at the ADAPTER — the last thing before the wire — and CALLED THROUGH, so the
  // engine's overlay is reconciled rather than frozen. See `resurface-now-shell.test.ts`.
  const real = FixturesAdapter.prototype.mutate;
  vi.spyOn(FixturesAdapter.prototype, "mutate").mockImplementation(async function (
    this: FixturesAdapter,
    ...args: Parameters<FixturesAdapter["mutate"]>
  ) {
    sent.push(args[0] as EngineMutation);
    return real.apply(this, args);
  } as never);
});

afterEach(async () => {
  await unmount();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("Done on a PINNED message — the deliberate release, nothing else", () => {
  it("the bar offers Done in the read slot, and no bare Mark-as-read beside it", async () => {
    await mountShell();
    const id = await pinSelected();
    /* Declared: at the seated Ohbox the Done of a resurfaced letter is on the list's row. */
    expect(doneBesideRowOf(id), "the pinned message's bar has no Done").toBeTruthy();
    // The slot is a slot: on a pinned message the release owns it, the plain directions do not.
    expect(barButton("Mark read")).toBeUndefined();
    expect(barButton("Mark unread")).toBeUndefined();
  });

  it("clicking it sends ONE deliberate mark_seen — no via, no triage_set", async () => {
    await mountShell();
    const id = await pinSelected();

    sent = [];
    /* Declared: the Done is on the list's row at the seated Ohbox. */
    await click(doneBesideRowOf(id));

    const seen = kinds("mark_seen") as Array<{ messageIds: string[]; unread: boolean; via?: string }>;
    expect(seen, "the press reached the adapter as nothing at all").toHaveLength(1);
    expect(seen[0]!.messageIds).toEqual([id]);
    expect(seen[0]!.unread).toBe(false);
    // Deliberate means NO label: a `via: "glance"` here would be dropped by the engine's pin
    // filter and the release would never reach the server.
    expect(seen[0]!.via, "the release was labelled a glance").toBeUndefined();
    // And no second writer: the read itself spends the pin, on both sides of the wire.
    expect(kinds("triage_set"), "a triage_set rode along with the release").toHaveLength(0);
  });

  it("the pin is spent first-frame, and the row stands FIRST under Earlier", async () => {
    await mountShell();
    const before = await cursorOnOlderEarlierRow();
    const id = await pinSelected();

    /* Declared: the Done is on the list's row at the seated Ohbox. */
    await click(doneBesideRowOf(id));
    // First frame: the release control is gone with the pin it released (the row itself keeps
    // its slot for the slide — see `MessageRow.actions` — but offers nothing).
    expect(doneBesideRowOf(id), "a spent pin still offers Done").toBeNull();

    // The slide (SETTLE_MS = 280) re-files the row under "Earlier", at its top: the release
    // places the letter by the moment it was done (`openReadAt`), not by its arrival.
    await act(async () => { vi.advanceTimersByTime(400); });
    expect(idsInGroup("Resurfaced")).toEqual([]);
    const earlier = idsInGroup("Earlier");
    expect(earlier.indexOf(id), "Done filed the row at its arrival, not at the top of Earlier").toBe(0);
    expect(earlier).toEqual([id, ...before.filter((x) => x !== id)]);
  });

  it("the toast says it is at the top of Earlier, and its Undo puts it back under Resurfaced", async () => {
    await mountShell();
    await cursorOnOlderEarlierRow();
    const id = await pinSelected();
    await click(doneBesideRowOf(id));
    await act(async () => { vi.advanceTimersByTime(400); });

    const report = toastSaying("Done — at the top of Earlier");
    expect(report, `the toast said: ${toastTexts().join(" | ")}`).toBeTruthy();
    const undo = [...report!.querySelectorAll("button")].find((b) => (b.textContent ?? "").trim().startsWith("Undo"));
    expect(undo, "the toast offers no Undo").toBeTruthy();
    await click(undo);
    for (let i = 0; i < 4; i++) await act(async () => { await Promise.resolve(); });
    await act(async () => { vi.advanceTimersByTime(400); });
    expect(idsInGroup("Resurfaced"), "Undo did not put the letter back under Resurfaced").toEqual([id]);
    expect(idsInGroup("Earlier")).not.toContain(id);
  });
});

/**
 * The Ohbox's Resurfaced block is one row per CONVERSATION now, so its Done goes through the
 * batched `bulk.run("done", ids)` seam rather than the per-message `onAction` the bar uses. That
 * is a NEW case in `onBulkAction`, and this file's own premise applies to it hardest: the switch
 * it lives in ends in a `default` that parses anything unrecognised as `move:<view>`, so a typo
 * in the case label does not fail — it MOVES the conversation.
 */
describe("Done on the Resurfaced ROW — the batched release, at the adapter", () => {
  it("sends ONE deliberate mark_seen for the row's members, and moves nothing", async () => {
    await mountShell();
    const id = await pinSelected();

    sent = [];
    const rowEl = host!.querySelector<HTMLElement>(`[role=list][aria-label="Resurfaced"] :is(.row, .oh-row[data-listing])[data-id="${id}"]`);
    expect(rowEl, "the pinned row is not under Resurfaced").toBeTruthy();
    await click(doneBeside(rowEl));

    const seen = kinds("mark_seen") as Array<{ messageIds: string[]; unread: boolean; via?: string }>;
    expect(seen, "the row's Done reached the adapter as nothing at all").toHaveLength(1);
    expect(seen[0]!.messageIds).toEqual([id]);
    expect(seen[0]!.unread).toBe(false);
    expect(seen[0]!.via, "the release was labelled a glance").toBeUndefined();
    // This member carries no booking, so there is nothing to clear — and NOTHING MOVED, which is
    // what the `default` arm would have done with an action label it did not know.
    expect(kinds("triage_set"), "a triage_set rode along with a pin that had no booking").toHaveLength(0);
    expect(kinds("move"), "the release was parsed as a move").toHaveLength(0);
  });

  it("spends the pin first-frame and files the row FIRST under Earlier, as the bar's Done does", async () => {
    await mountShell();
    const before = await cursorOnOlderEarlierRow();
    const id = await pinSelected();
    const rowEl = host!.querySelector<HTMLElement>(`[role=list][aria-label="Resurfaced"] :is(.row, .oh-row[data-listing])[data-id="${id}"]`);
    await click(doneBeside(rowEl));

    await act(async () => { vi.advanceTimersByTime(400); });
    expect(idsInGroup("Resurfaced")).toEqual([]);
    expect(idsInGroup("Earlier").indexOf(id)).toBe(0);
    expect(idsInGroup("Earlier")).toEqual([id, ...before.filter((x) => x !== id)]);
    expect(toastSaying("Done — at the top of Earlier"), `the toast said: ${toastTexts().join(" | ")}`).toBeTruthy();
  });
});

describe("Done on a SCHEDULED row — the same release, plus the cancelled booking", () => {
  it("the pile row's Done sends triage_set:none AND the deliberate mark_seen", async () => {
    await mountShell();
    // Book a return for the message under the cursor: Resurface → Tomorrow parks it into the
    // Resurface pile (one pile only — it leaves the Ohbox entirely).
    const id = cursorRow(host!)?.dataset.id;
    expect(id).toBeTruthy();
    await key("Enter");
    await openResurface();
    await click(barButton("Tomorrow"));

    // To the Resurface pile — by the hash, the way a link arrives, because jsdom's own
    // hashchange task does not run under fake timers.
    await act(async () => {
      window.location.hash = "#/triage/resurface";
      window.dispatchEvent(new Event("hashchange"));
    });

    const bookedRow = () => host!.querySelector<HTMLElement>(
      `[role=list][aria-label="Resurface"] .oh-row[data-id="${id}"]`,
    );
    expect(bookedRow(), "the booked message is not in the Resurface pile").toBeTruthy();
    const done = doneBeside(bookedRow());

    sent = [];
    await click(done);

    // The booking is cancelled — the same un-triage the horizon toggles use, never a new state…
    const sets = kinds("triage_set") as Array<{ messageId: string; state: string }>;
    expect(sets).toHaveLength(1);
    expect(sets[0]!.messageId).toBe(id);
    expect(sets[0]!.state).toBe("none");
    // …and the SAME deliberate release files it: read, stamped, top of Earlier.
    const seen = kinds("mark_seen") as Array<{ messageIds: string[]; unread: boolean; via?: string }>;
    expect(seen).toHaveLength(1);
    expect(seen[0]!.messageIds).toEqual([id]);
    expect(seen[0]!.unread).toBe(false);
    expect(seen[0]!.via).toBeUndefined();

    // The pile lets go of the row in the same gesture.
    expect(bookedRow()).toBeNull();
  });
});

describe("a focused Done the press takes away gives the keyboard to the list (the shell's one focus rule)", () => {
  /* `focus-follows`: a focused control the page removes (a row's Done) lands on the row after it, else the row before
     it, as for any control a verb takes away; never the page, never a control of the list's head. */
  it("the keyboard lands on the row that stood after the pinned row", async () => {
    await mountShell();
    const id = await pinSelected();
    const rowEl = host!.querySelector<HTMLElement>(`[role=list][aria-label="Resurfaced"] :is(.row, .oh-row[data-listing])[data-id="${id}"]`);
    const done = doneBeside(rowEl);
    expect(done, "the premise: the pinned row offers Done").toBeTruthy();
    const rows = ohboxRows(host!);
    const after = rows[rows.indexOf(rowEl!) + 1]?.dataset.id;
    expect(after, "the premise: a row stands after the pinned one").toBeTruthy();
    await act(async () => { done!.focus(); });
    expect(document.activeElement, "the premise: Done holds the keyboard").toBe(done);
    await click(done);
    for (let i = 0; i < 4; i++) await act(async () => { await Promise.resolve(); });
    expect(done!.isConnected, "the premise: the press took Done away").toBe(false);
    const at = document.activeElement as HTMLElement | null;
    const where = at === null || at === document.body ? "the page" : at.outerHTML.slice(0, 120);
    expect(at?.closest(":is(.row, .oh-row[data-listing])")?.getAttribute("data-id"), `after Done the keyboard is on ${where}`).toBe(after);
  });
});
