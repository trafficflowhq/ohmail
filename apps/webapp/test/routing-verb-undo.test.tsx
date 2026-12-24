/** @vitest-environment jsdom */
import type { EngineMutation } from "@ohmail/wire";
import { MutationRejectedError } from "@ohmail/client-engine";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { NextIntlClientProvider } from "next-intl";
import { FixturesAdapter } from "@ohmail/testing/adapter";
import { ThemeProvider, ToastHost } from "@ohmail/ui";
import messages from "../messages/en.json";
import { UNDO_MS } from "@ohmail/app-logic/screener/screener-state";
import { barVerb, menuItem, ohboxRows, openLetter, reportPress, reportSays } from "./ohbox/_finders.js";

/**
 * MOVE, FILE AND JUNK CAN BE TAKEN BACK — driven through the whole shell, counted at the adapter.
 *
 * The press is two halves: the mail moves NOW and the sender's ROUTING is held for `UNDO_MS`
 * (`routing-undo.ts`), because no rule mutation has a wire inverse. So the cases here read the
 * wire twice — at the press, where a rule must NOT be, and past the window, where exactly one
 * must — and they read Undo as the mutations it dispatched and the rule it never let out, never
 * as view state.
 */

// See `verb-undo-shell.test.tsx` for why React is published as a global.
(globalThis as unknown as { React: unknown }).React = React;
process.env.NEXT_PUBLIC_API_BASE = "/api";

(globalThis as unknown as { CSS: { escape: (s: string) => string } }).CSS ??= {
  escape: (v: string) => String(v).replace(/["\\]/g, "\\$&"),
};
/*
 * The frame's report animates its way in and out (the kit's motion), and jsdom has no Web Animations and no token
 * sheet: the kit's recipe for this case (K7-2, `r2-kit-asks-7`): the fade is given its length on the report (the
 * paper fade, `--d-hush`), and an animation ends by this file's own clock, so a report whose window has ended is
 * still in the tree through its fade and takes a press there, as in a browser (the late Undo below).
 */
document.head.append(Object.assign(document.createElement("style"), { textContent: ".oh-report{--d-hush:700ms}" }));
Element.prototype.animate = function (_frames: Keyframe[] | PropertyIndexedKeyframes | null, timing?: number | KeyframeAnimationOptions) {
  let end: ReturnType<typeof setTimeout> | undefined;
  return {
    cancel: () => clearTimeout(end),
    addEventListener: (_event: string, done: () => void) => {
      end = setTimeout(done, (timing as KeyframeAnimationOptions).duration as number);
    },
  } as unknown as Animation;
};

const h = React.createElement;
const act = (React as unknown as { act: (cb: () => Promise<void> | void) => Promise<void> }).act;
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLDivElement | null = null;
let sent: EngineMutation[] = [];

/** The adapter's own `mutate`, read at import — before any test's spy is installed over it. */
const realMutate = FixturesAdapter.prototype.mutate;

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
  const { MailShell: AppShell } = await import("./_mail-shell.js");
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      h(NextIntlClientProvider, {
        locale: "en", messages, timeZone: "UTC", now: new Date("2026-08-02T09:00:00.000Z"),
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

const key = async (k: string): Promise<void> => {
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
  });
};

const flush = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await act(async () => { await Promise.resolve(); });
};

/** What the press answered, and its Undo: the frame's report at a seated place (today's shell's toast). */
const toastText = (): string => reportSays();
const undoButton = (): HTMLButtonElement | null => reportPress();

const buttonStarting = (label: string): HTMLButtonElement | undefined =>
  [...host!.querySelectorAll<HTMLButtonElement>("button")]
    .find((b) => (b.textContent ?? "").trim().startsWith(label));

const click = async (b: HTMLButtonElement | undefined): Promise<void> => {
  expect(b, "nothing to click").toBeTruthy();
  await act(async () => { b!.click(); });
  await flush();
};

/** Every mutation of this kind the adapter was asked to perform, in order. */
const kinds = (kind: string) => sent.filter((m) => m.kind === kind);
/** Anything that writes where a sender's mail goes from now on. */
const routing = () => sent.filter((m) => m.kind.startsWith("rule_") || m.kind === "screener_decide");

/** More microtask turns than `flush`: these tests drive a longer chain (hold → answer → report → Undo → report). */
const drain = async (): Promise<void> => {
  for (let i = 0; i < 60; i++) await act(async () => { await Promise.resolve(); });
};

/** One answer held for the test: settled or refused by hand, whenever the test says. */
function heldAnswer() {
  let settle!: () => void;
  let refuse!: (reason: unknown) => void;
  const promise = new Promise<void>((res, rej) => { settle = res; refuse = rej; });
  return { promise, settle, refuse };
}

/**
 * HOLD the first `move` and the first `mark_seen` — each on its own answer — and let every other call
 * through, counted at the adapter as the beforeEach spy counts it. Installed BEFORE the press, so the
 * press's own move is the held one and the Read is the second held call.
 */
function holdFirstMoveAndRead() {
  const move = heldAnswer();
  const read = heldAnswer();
  let moveHeld = false;
  let readHeld = false;
  vi.mocked(FixturesAdapter.prototype.mutate).mockImplementation(async function (
    this: FixturesAdapter,
    ...args: Parameters<FixturesAdapter["mutate"]>
  ) {
    const m = args[0] as EngineMutation;
    if (m.kind === "move" && !moveHeld) { moveHeld = true; await move.promise; }
    else if (m.kind === "mark_seen" && !readHeld) { readHeld = true; await read.promise; }
    sent.push(m);
    return realMutate.apply(this, args);
  } as never);
  return { move, read };
}

/** The press that both answers below wait for: the move to News, then the Read of the row beside it. */
async function pressMoveThenRead(): Promise<ReturnType<typeof holdFirstMoveAndRead>> {
  const hold = holdFirstMoveAndRead();
  await moveFocusedTo("News");
  expect(kinds("move"), "the press's move was not the held call").toEqual([]);
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "I", shiftKey: true, bubbles: true, cancelable: true }));
  });
  expect(kinds("mark_seen"), "the Read was not the held call").toEqual([]);
  return hold;
}

/** Enter the focused row, open its Move menu, and pick a destination. */
async function moveFocusedTo(place: string): Promise<void> {
  if (openLetter(document) === null) { await key("Enter"); await flush(); }
  await click(barVerb(document, "More") ?? undefined);
  await click((menuItem("Move") as HTMLButtonElement | null) ?? undefined);
  await click((menuItem(place) as HTMLButtonElement | null) ?? undefined);
}

/** Close the routing window — the REAL constant, on the fake clock this file installs. */
async function closeTheWindow(): Promise<void> {
  await act(async () => { vi.advanceTimersByTime(UNDO_MS + 1000); });
  await flush();
}

beforeEach(() => {
  vi.useFakeTimers();
  setViewport();
  window.location.hash = "#/ohbox";
  sent = [];
  try { window.localStorage.clear(); } catch { /* a jar that refuses is its own case, below */ }
  // Counted at the ADAPTER — the last thing before the wire — and CALLED THROUGH, so the
  // engine's overlay is reconciled rather than frozen. `verb-undo-shell.test.tsx`'s rig.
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

describe("a routing press is two halves and one sentence", () => {
  it("the mail moves at the press and the rule does not — the toast carries Undo", async () => {
    await mountShell();
    await moveFocusedTo("News");

    expect(kinds("move").length, "the mail did not move at the press").toBeGreaterThan(0);
    /* The press rewrites the route: its moves are no override of it (`pressRule`). */
    expect(kinds("move").every((m) => (m as { pressRule?: true }).pressRule === true),
      "a rule press's move would count against the route it rewrites").toBe(true);
    expect(routing(), "a rule went out inside the window — there would be nothing to undo")
      .toEqual([]);
    expect(undoButton(), "the Move toast carries no Undo").toBeTruthy();
  });

  it("Undo puts the mail back and NO rule is ever made", async () => {
    await mountShell();
    await moveFocusedTo("News");
    const moved = kinds("move") as Array<{ messageId: string; folder: string }>;
    expect(moved.length).toBeGreaterThan(0);

    sent = [];
    await click(undoButton() ?? undefined);

    /* THE MAIL CAME BACK — the engine's own inverse on the wire, never a local state hack. */
    const back = kinds("move") as Array<{ messageId: string; folder: string }>;
    expect(back.length, "Undo dispatched no move").toBeGreaterThan(0);
    expect(back.every((m) => (m as { pressRule?: true }).pressRule === true),
      "taking the press back would count against the route as a correction").toBe(true);
    expect(new Set(back.map((m) => m.folder)), "the mail went back to the place it was filed in")
      .not.toContain("ohmail/News");
    expect(toastText(), "the Undo does not say that no rule was made").toBe("Undone · News, no rule");

    /* AND THE WINDOW IS GONE WITH IT: letting the clock run past it sends nothing. */
    sent = [];
    await closeTheWindow();
    expect(routing(), "the cancelled rule was written when the window would have closed")
      .toEqual([]);
  });

  it("`z` presses the same offer, and a second press takes nothing back", async () => {
    await mountShell();
    await moveFocusedTo("News");

    sent = [];
    await key("z");
    await flush();
    expect(kinds("move").length, "z did not press the live offer").toBeGreaterThan(0);

    sent = [];
    await key("z");
    await flush();
    expect(sent, "a second z re-dispatched the undo").toEqual([]);
  });

  it("left alone, the rule is made when the window closes — once", async () => {
    await mountShell();
    await moveFocusedTo("News");
    expect(routing()).toEqual([]);

    await closeTheWindow();
    const wrote = routing();
    expect(wrote.length, "the window closed and no rule was made").toBeGreaterThan(0);

    /* ONCE. A second turn of the clock has nothing left to send. */
    sent = [];
    await closeTheWindow();
    expect(routing(), "the rule was written a second time").toEqual([]);
  });

  it("a late Undo takes the mail back and does NOT claim the rule was never made", async () => {
    await mountShell();
    await moveFocusedTo("News");
    const offer = undoButton();
    expect(offer).toBeTruthy();

    // Just past the window, inside the capsule's fade: the rule is sent and the button is still
    // in the tree (it leaves after the fade), so a late press is reachable and must tell the
    // truth — the mail comes back, the rule stands.
    await act(async () => { vi.advanceTimersByTime(UNDO_MS + 100); });
    await flush();
    expect(routing().length, "the window did not close").toBeGreaterThan(0);
    expect(offer!.isConnected, "the premise: the late press is reachable").toBe(true);

    sent = [];
    await act(async () => { offer!.click(); });
    await flush();
    /* POSITIVELY, because the negative form passed for nothing: measured, `toastText()` read
       empty after the clock ran and `not.toBe(…)` was true of a toast that was not there. The
       mail must come back AND the sentence must be the plain one. */
    expect(kinds("move").length, "the late Undo dispatched no move, so nothing below reads")
      .toBeGreaterThan(0);
    expect(toastText(), "a late Undo claimed no rule was made over a rule that was")
      .toBe("Undone · 1 · News");
  });

  it("two z cancel the held rule while a newer Read is still being saved", async () => {
    await mountShell();
    await moveFocusedTo("News");
    let answer: () => void = () => {};
    const spy = FixturesAdapter.prototype.mutate;
    vi.mocked(FixturesAdapter.prototype.mutate).mockImplementationOnce(async function (
      this: FixturesAdapter, ...args: Parameters<FixturesAdapter["mutate"]>
    ) {
      await new Promise<void>((r) => { answer = r; });
      return spy.apply(this, args);
    } as never);

    sent = [];
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "I", shiftKey: true, bubbles: true, cancelable: true }));
    });
    await key("z");
    await key("z");
    await act(async () => { vi.advanceTimersByTime(8500); });
    await act(async () => { answer(); });
    await flush();
    expect(kinds("mark_seen").length, "the premise: the Read was the held call").toBeGreaterThan(0);
    /* THE RULE WAITS ON ITS OWN CLOCK. Cancelling a rule that has not been sent must not wait for
       the newer act's answer, or the window closes while the reader still holds the door. */
    expect(routing(), "the held rule went out behind an unanswered Read").toEqual([]);
  });

  it("a move answered after the Undo window still goes back", async () => {
    await mountShell();
    const hold = await pressMoveThenRead();
    await key("z");
    await key("z");
    // Past the window before either answer comes: the Undo is asked, the rule cut, both answers still held.
    await act(async () => { vi.advanceTimersByTime(8500); });
    await act(async () => { hold.move.settle(); });
    await drain();
    await act(async () => { hold.read.settle(); });
    await drain();

    /* THE LETTER CAME BACK, however late the answer: one move to News at the press, exactly one move
       back to where it stood, the Read flipped once and back, and no rule sent — the Undo cancelled it
       and the report says so. */
    const moves = kinds("move") as Array<{ messageId: string; folder: string }>;
    expect(moves.map((m) => m.folder), "the letter did not go once to News and once back to the inbox")
      .toEqual(["ohmail/News", "INBOX"]);
    const reads = kinds("mark_seen") as Array<{ unread: boolean }>;
    expect(reads.map((m) => m.unread), "the Read was not flipped once and back").toEqual([false, true]);
    expect(routing(), "a rule went out although the Undo had cancelled it").toEqual([]);
    expect(toastText(), "the report does not say the Undo took the move and the rule back")
      .toBe("Undone · News, no rule");
  });

  it("a move answered in time is cancelled once", async () => {
    await mountShell();
    const hold = await pressMoveThenRead();
    await key("z");
    await key("z");
    // Inside the window: the answer must not replace the asked offer — the cancellation stays cut once.
    await act(async () => { vi.advanceTimersByTime(1000); });
    await act(async () => { hold.move.settle(); });
    await drain();
    await act(async () => { hold.read.settle(); });
    await drain();

    const moves = kinds("move") as Array<{ messageId: string; folder: string }>;
    expect(moves.map((m) => m.folder), "the letter did not go once to News and once back to the inbox")
      .toEqual(["ohmail/News", "INBOX"]);
    const reads = kinds("mark_seen") as Array<{ unread: boolean }>;
    expect(reads.map((m) => m.unread), "the Read was not flipped once and back").toEqual([false, true]);
    expect(routing(), "a rule went out although the Undo had cancelled it").toEqual([]);
    expect(toastText(), "the report lost the words that no rule was made").toBe("Undone · News, no rule");
  });

  it("a Read refused instead of answered still lets the move go back", async () => {
    await mountShell();
    const hold = await pressMoveThenRead();
    await key("z");
    await key("z");
    await act(async () => { vi.advanceTimersByTime(8500); });
    await act(async () => { hold.move.settle(); });
    await drain();
    await act(async () => { hold.read.refuse(new MutationRejectedError("Read refused", { status: 403, retryable: false })); });
    await drain();

    const moves = kinds("move") as Array<{ messageId: string; folder: string }>;
    expect(moves.map((m) => m.folder), "the refused Read kept the letter in News")
      .toEqual(["ohmail/News", "INBOX"]);
    expect(routing(), "a rule went out although the Undo had cancelled it").toEqual([]);
  });

  it.each([403, 404])("a move refused with %i after z is not said to leave a rule behind", async (status) => {
    await mountShell();
    const hold = await pressMoveThenRead();
    await key("z");
    await key("z");
    await act(async () => { vi.advanceTimersByTime(8500); });
    await act(async () => { hold.move.refuse(new MutationRejectedError("Move refused", { status, retryable: false })); });
    await drain();
    const shown = document.body.textContent ?? "";
    expect(shown, "the refusal was not said").toMatch(/refused|no longer|gone|can.t|couldn.t/iu);
    expect(shown, "a rule already cancelled is said to stand").not.toContain("may still go to");
    await act(async () => { hold.read.settle(); });
    await drain();
    expect(kinds("move"), "a letter that never moved was moved back").toEqual([]);
    expect(routing()).toEqual([]);
  });
});
