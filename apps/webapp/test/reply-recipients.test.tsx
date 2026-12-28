/** @vitest-environment jsdom */
import type { EmailAddress, EngineDraft, EngineMessage } from "@ohmail/wire";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { NextIntlClientProvider } from "next-intl";
import { ThemeProvider, ToastHost } from "@ohmail/ui";
import messages from "../messages/en.json";
import { typeInto } from "./fixtures/rich-editor-driver";
import {
  formatRecipientLine,
  replyEnvelopeOnWire,
  replyEnvelopePlan,
} from "@ohmail/app-logic/writing/compose-from";
import { parseRecipients } from "@ohmail/app-logic/writing/compose";
import { canSend } from "@ohmail/app-logic/writing/mail-send";

/**
 * THE REPLY'S RECIPIENTS ARE ALWAYS EDITABLE — and until they are edited, NOTHING changed.
 *
 * Reported: *"if reply or reply all, the receivers should always be editable, also cc and bcc,
 * no matter if reply, reply all or wherever this appears."* The head that names the audience
 * is a button now; pressing it opens the same To/Cc/Bcc chip rows Compose has, prefilled with
 * exactly what the head claimed, and from then on the user's strings ARE the envelope.
 *
 * Two invariants carry this file:
 *
 *  1. UNTOUCHED ⇒ BYTE-IDENTICAL. `replyEnvelopePlan(…, edit: null)` must be the derivation
 *     `sendReply` always made — `inline-reply.test.ts` pins the wire's exact key set for the
 *     untouched path, and the pure half is pinned here.
 *  2. BCC IS NEVER DERIVED. No reply of any kind blind-copies anybody (`types.ts`): however
 *     rich the parent's To/Cc lists are, a blind recipient exists only when somebody TYPED
 *     one. Derive one from the parent and the first test below goes red.
 */
(globalThis as unknown as { React: unknown }).React = React;
process.env.NEXT_PUBLIC_API_BASE = "/api";

const h = React.createElement;
const act = (React as unknown as { act: (cb: () => Promise<void> | void) => Promise<void> }).act;
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const addr = (address: string, name: string | null = null): EmailAddress => ({ name, address });

/* ══ the pure plan ══════════════════════════════════════════════════════════════════════ */

describe("replyEnvelopePlan — untouched, the computed envelope stands", () => {
  const MINE = ["me@example.test"];
  const parent = {
    from: addr("lena@atelier.example", "Lena"),
    to: [addr("me@example.test"), addr("piet@atelier.example")],
    cc: [addr("dana@atelier.example")],
  };

  it("NEVER derives a bcc — not on a plain reply, not on a reply-all, whatever the parent holds", () => {
    // The invariant. The parent above carries plenty of recipients to be tempted by; a blind
    // recipient exists only when somebody typed one. Derive `bcc` from the parent's lists in
    // `replyEnvelopePlan` and both assertions go red.
    expect(replyEnvelopePlan(parent, MINE, false, null).bcc).toBeNull();
    expect(replyEnvelopePlan(parent, MINE, true, null).bcc).toBeNull();
    // …and off the wire entirely, not sent as an empty array.
    expect("bcc" in replyEnvelopeOnWire(replyEnvelopePlan(parent, MINE, true, null))).toBe(false);
  });

  it("plain reply: `to` stays null for the ordinary case — Engine.enrich keeps owning it", () => {
    const plan = replyEnvelopePlan(parent, MINE, false, null);
    expect(plan.to).toBeNull();
    expect(plan.cc).toBeNull();
    expect(replyEnvelopeOnWire(plan)).toEqual({});
  });

  it("reply-all: exactly `replyAllRecipients` — sender leads To, surviving Cc keeps its line", () => {
    const plan = replyEnvelopePlan(parent, MINE, true, null);
    expect(plan.to).toEqual([addr("lena@atelier.example", "Lena"), addr("piet@atelier.example")]);
    expect(plan.cc).toEqual([addr("dana@atelier.example")]);
  });

  it("a parent the mirror does not know puts nothing on the wire", () => {
    expect(replyEnvelopeOnWire(replyEnvelopePlan(null, MINE, true, null))).toEqual({});
  });
});

describe("replyEnvelopePlan — edited, the user's strings are the envelope", () => {
  const parent = { from: addr("lena@atelier.example"), to: [addr("me@example.test")], cc: [] };

  it("carries what was typed: to, cc and a TYPED bcc all reach the wire", () => {
    const plan = replyEnvelopePlan(parent, ["me@example.test"], false, {
      to: "piet@atelier.example, Dana <dana@atelier.example>",
      cc: "carla@atelier.example",
      bcc: "blind@example.test",
    });
    expect(plan.to?.map((a) => a.address)).toEqual(["piet@atelier.example", "dana@atelier.example"]);
    expect(plan.cc?.map((a) => a.address)).toEqual(["carla@atelier.example"]);
    expect(plan.bcc?.map((a) => a.address)).toEqual(["blind@example.test"]);
  });

  it("an emptied Cc leaves the key off the wire — removing everyone from a line removes the line", () => {
    const wire = replyEnvelopeOnWire(
      replyEnvelopePlan(parent, [], true, { to: "piet@atelier.example", cc: "", bcc: "" }),
    );
    expect(wire.to?.map((a) => a.address)).toEqual(["piet@atelier.example"]);
    expect("cc" in wire).toBe(false);
    expect("bcc" in wire).toBe(false);
  });

  it("a typo in ANY row empties the whole envelope — the compose rule, not 'send the valid ones'", () => {
    const plan = replyEnvelopePlan(parent, [], false, {
      to: "piet@atelier.example", cc: "nope", bcc: "",
    });
    expect(plan.to).toEqual([]);
    expect(plan.invalid.cc).toEqual(["nope"]);
    // …and the emptied set is refused at the one predicate every caller consults.
    expect(canSend({ phase: "idle" }, {
      kind: "mail_send", inReplyTo: "m1", body: "text", ...replyEnvelopeOnWire(plan),
    })).toBe(false);
  });

  it("removing every recipient blocks the send — an edited reply cannot go to nobody", () => {
    const plan = replyEnvelopePlan(parent, [], false, { to: "", cc: "", bcc: "" });
    expect(plan.to).toEqual([]);
    expect(canSend({ phase: "idle" }, {
      kind: "mail_send", inReplyTo: "m1", body: "text", ...replyEnvelopeOnWire(plan),
    })).toBe(false);
    // The UNTOUCHED reply still needs no recipient of its own — absent means enrich decides.
    expect(canSend({ phase: "idle" }, { kind: "mail_send", inReplyTo: "m1", body: "text" }))
      .toBe(true);
  });
});

describe("formatRecipientLine — the prefill round-trips through the parser", () => {
  it("keeps a safe display name and reads back to the same addresses", () => {
    const line = formatRecipientLine([addr("lena@atelier.example", "Lena"), addr("p@q.example")]);
    const parsed = parseRecipients(line);
    expect(parsed.invalid).toEqual([]);
    expect(parsed.addresses).toEqual([addr("lena@atelier.example", "Lena"), addr("p@q.example")]);
  });

  it("drops a name the blind comma-split would shred — the address is the envelope", () => {
    // Regression for the historical loss above, including the reply-all Cc line.
    const from = addr("tavi@lume.example", "Lume, Tavi");
    const copy = addr("neri@lume.example", "Miro, Neri");
    const reader = addr("sela@lume.example");
    const parent = { from, to: [reader], cc: [copy] };
    const line = formatRecipientLine([from]);
    expect(line).toBe(`"Lume, Tavi" <${from.address}>`);
    for (const all of [false, true]) {
      const seeded = replyEnvelopePlan(parent, [reader.address], all, null);
      const edited = replyEnvelopePlan(parent, [reader.address], all, {
        to: formatRecipientLine(seeded.to ?? [from]),
        cc: formatRecipientLine(seeded.cc ?? []),
        bcc: "",
      });
      expect(edited.to).toEqual([from]);
      expect(edited.cc).toEqual(all ? [copy] : null);
    }
    expect(parseRecipients(line).invalid).toEqual([]);
  });
});

/* ══ through the shell — the head opens, the edit reaches the adapter ═══════════════════ */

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
}

async function unmount(): Promise<void> {
  if (root) await act(async () => { root!.unmount(); });
  host?.remove();
  root = null;
  host = null;
}

/*
 * THE NEW SHELL's REPLY, by role and name (re-pointed from today's InlineReply by the older tests' sorting, share
 * write-1): History is not mounted, so the letter is opened at the Ohbox by its row and the reply by "r" where the
 * keys are. Write's reply stands in the open letter (the region "Open message"): its text the textbox "Reply body", its
 * people folded into the line "To" with the press "Change recipients" until they are changed, then the three lines
 * (the comboboxes "To", "Cc", "Bcc"; a person in a line is its press "Remove <address>"), its subject the line
 * "Subject", its verbs the toolbar "Actions". Today's Escape that closed the reply is its leave key in its text.
 */
async function mountShell(rowId?: string): Promise<void> {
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
  // Open the Ohbox's first letter — or the letter `rowId` names — by its row, then its reply
  // with the product's own key.
  const rowOf = (): HTMLElement | null =>
    rowId === undefined
      ? firstRow()
      : host!.querySelector<HTMLElement>(`section[aria-label="Messages"] .oh-row[data-id="${rowId}"]`);
  const deadline = Date.now() + 10_000;
  let row = rowOf();
  while (!row && Date.now() <= deadline) {
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    row = rowOf();
  }
  expect(row, "the Ohbox listed no letter").not.toBeNull();
  await act(async () => {
    row!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    row!.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    row!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await settle();
  await key("r");
  await settle();
}

const firstRow = (): HTMLElement | null =>
  host!.querySelector<HTMLElement>('section[aria-label="Messages"] .oh-row[data-id]');

/** A key where the keys are: the focused row or field. */
const key = async (k: string, init: KeyboardEventInit = {}): Promise<void> => {
  await act(async () => {
    (document.activeElement ?? document).dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...init }));
  });
};

const reply = (): HTMLElement => host!.querySelector<HTMLElement>('[role="region"][aria-label="Open message"]')!;
const replyText = (): HTMLElement | null =>
  reply()?.querySelector<HTMLElement>('[role="textbox"][aria-label="Reply body"]') ?? null;

/** The reply's rich editor, waited for by real time: its cold lazy import outlasts any tick count under load. */
async function replyEditor(): Promise<HTMLElement> {
  const deadline = Date.now() + 10_000;
  let editor = replyText();
  while (!editor && Date.now() <= deadline) {
    await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
    editor = replyText();
  }
  expect(editor, "the reply's rich editor never mounted").not.toBeNull();
  return editor!;
}

/** The people line named `label` inside the opened reply. */
function rowInput(label: string): HTMLInputElement {
  return reply().querySelector<HTMLInputElement>(`[role="combobox"][aria-label="${label}"]`)!;
}

/** The people a line holds, each as the address it shows beside its name (the kit's person in a line). */
function lineHolds(label: string): string[] {
  const group = reply().querySelector<HTMLElement>(`[role="group"][aria-label="${label}"]`);
  return [...(group?.querySelectorAll<HTMLElement>("[data-person]") ?? [])]
    .map((p) => [p, ...p.querySelectorAll("*")].map((e) => (e.textContent ?? "").trim())
      .find((text) => /^[^\s<>@]+@[^\s<>@]+$/.test(text)) ?? (p.textContent ?? "").trim())
    .filter(Boolean);
}

async function typeRecipient(label: string, text: string): Promise<void> {
  const el = rowInput(label);
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
    el.focus();
    setter.call(el, text);
    el.setSelectionRange(text.length, text.length);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  });
}

/** The reply's subject: one line of its head, a field that holds the whole subject. */
const subjectInput = (): HTMLInputElement | null =>
  reply()?.querySelector<HTMLInputElement>('input[aria-label="Subject"]') ?? null;

/**
 * The reply's head is one line (To and the names) until Change recipients is pressed, which opens From, To, Cc Bcc
 * and the subject as the rows a new message has. This presses it where the head is still folded.
 */
async function openTheRows(): Promise<void> {
  const change = [...(reply()?.querySelectorAll<HTMLButtonElement>("button") ?? [])]
    .find((b) => b.textContent?.trim() === "Change recipients");
  if (change) await act(async () => { change.click(); });
}

/** The folded people's press (today's head button): "Change recipients". */
const changePeople = (): HTMLButtonElement | null =>
  [...(reply()?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find((b) => b.textContent?.trim() === "Change recipients") ?? null;

const sendButton = (): HTMLButtonElement =>
  [...reply().querySelectorAll<HTMLButtonElement>('[role="toolbar"][aria-label="Actions"] button')]
    .find((b) => b.getAttribute("aria-label") === "Send")!;

/** Escape in the reply's text: its leave key (today's Escape that closed the editor). */
async function leaveReply(): Promise<void> {
  const text = replyText();
  expect(text, "no reply open to leave").not.toBeNull();
  await act(async () => {
    text!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  });
  await settle();
}

async function settle(): Promise<void> {
  for (let i = 0; i < 8; i++) await act(async () => { await Promise.resolve(); });
}

// The first mount of a run also loads the whole shell and the rich editor: many seconds on a slow machine, and no part
// of any case. Their own code is all that is loaded here; nothing is mounted.
beforeAll(async () => {
  await Promise.all([
    import("./_mail-shell.js"),
    import("@ohmail/testing/adapter"),
    import("@ohmail/app/write/editor"),
  ]);
}, 60_000);

beforeEach(() => {
  setViewport();
  // jsdom draws no animation: the frame's report leaves through `animate`.
  Element.prototype.animate ??= (() => ({ cancel() {}, finished: Promise.resolve() })) as unknown as Element["animate"];
  Element.prototype.scrollIntoView ??= () => {};
  window.location.hash = "#/ohbox";
  try { window.localStorage.clear(); } catch { /* storage blocked */ }
});

afterEach(async () => {
  await unmount();
  vi.restoreAllMocks();
});

describe("ONE set of own addresses decides who Reply all offers AND who it sends to", () => {
  /**
   * ── THE SCREEN AND THE WIRE HAD TWO DIFFERENT ANSWERS TO "WHO AM I" ────────────────────
   *
   * `compose-from.ts`'s header states the discipline: the surface renders from these functions
   * and the shell builds the mutation from them, "so there is no second implementation for one
   * of them to drift into". The comment above `sendReply`'s call says its resolution is "the
   * same call that let the button render". It was not the same ARGUMENT.
   *
   *   · the bar's predicate and the head read `ownAddresses` — `GET /mailboxes`, else a boot
   *     cache, else `[]`;
   *   · `sendReply` passed `fromOptions.map(o => o.address)` — the same facts when there are
   *     facts, but the MIRROR's mailbox rows when there are none.
   *
   * They differ on exactly the surfaces with no `GET /mailboxes`: `?demo=1` and the desktop
   * shell, where the mirror does carry addresses. There the bar computed with an unknown reader
   * and the send computed with a known one, and the first case below is what that costs.
   *
   * The fix is the argument, not the functions: both read `ownAddresses`. The better answer —
   * teaching `ownAddresses` the mirror fallback, so those surfaces know the reader everywhere —
   * is a wider change (it moves the "me" chip, the address book's exclusion and the screening
   * baseline on the desktop too) and is left for a slice that can measure it.
   */
  it("a self-authored parent: the two sources disagree, so the head and the wire would too", () => {
    // Sent by the reader to one other person. Two To slots, one of them the reader's own.
    const parent = {
      from: addr("me@example.test"),
      to: [addr("me@example.test"), addr("piet@atelier.example")],
      cc: [] as EmailAddress[],
    };
    // KNOWN reader (facts present): "all" adds nobody the plain reply misses, so there is no
    // reply-all envelope and the plan falls through to the plain answer — Piet alone.
    const known = replyEnvelopePlan(parent, ["me@example.test"], true, null);
    expect(known.to).toEqual([addr("piet@atelier.example")]);
    // UNKNOWN reader (`[]`): the reader cannot be filtered, so the envelope keeps the reader's
    // own address on it. That is the documented degradation — and it is a DIFFERENT envelope.
    const unknown = replyEnvelopePlan(parent, [], true, null);
    expect(unknown.to).toEqual([addr("me@example.test"), addr("piet@atelier.example")]);
    expect(unknown.to, "the two sources are not interchangeable").not.toEqual(known.to);
  });

  it("so `sendReply` resolves the envelope from `ownAddresses` — the predicate's own source", () => {
    /**
     * A source guard, because the failure is quiet: both arguments are a `string[]` of the
     * account's addresses and they agree wherever `GET /mailboxes` answers, which is every
     * surface a test like this normally mounts. `fromOptions` is the FROM selector's list — what
     * this account may send AS — and it is the right answer to a different question.
     */
    const src = readFileSync(
      [
        resolve(process.cwd(), "../../packages/app-logic/src/writing/shell-compose.ts"),
        resolve(process.cwd(), "packages/app-logic/src/writing/shell-compose.ts"),
      ].find(existsSync)!,
      "utf8",
    );
    const call = /replyEnvelopePlan\(\s*([\s\S]*?)\)\s*;/.exec(src);
    expect(call, "sendReply no longer builds the envelope through replyEnvelopePlan").not.toBeNull();
    expect(
      call![1],
      "the wire resolves who the reader is from the FROM selector, not from the identity the bar used",
    ).not.toMatch(/fromOptions/);
    expect(call![1], "the wire must read the same `ownAddresses` the predicate does")
      .toMatch(/\bownAddresses\b/);
  });
});

describe("the reply's subject edits in place — and threading never depends on it", () => {
  /**
   * ITEM: SUBJECT EDITABLE-IN-PLACE ON REPLY. The subject renders as calm plain text (a button
   * wearing prose, `.reply-subject`), never a form field; pressing it swaps in an input holding
   * the FULL subject — the `Re:` prefix exposed, handled rather than fought. The edited text
   * rides the mutation's `subject`; `inReplyTo` rides regardless, which is what the server's
   * `In-Reply-To`/`References` derivation reads — the conversation stays whole whatever the
   * subject says, so no warning banner is owed and none renders.
   */
  it("plain text → input on press; the FULL subject (Re: exposed); the edit rides the wire beside inReplyTo", async () => {
    const { FixturesAdapter } = await import("@ohmail/testing/adapter");
    const seen: Array<Record<string, unknown>> = [];
    const real = FixturesAdapter.prototype.mutate;
    vi.spyOn(FixturesAdapter.prototype, "mutate").mockImplementation(function (
      this: unknown, m: unknown, opts: unknown,
    ) {
      seen.push(m as Record<string, unknown>);
      return (real as (this: unknown, m: unknown, o: unknown) => Promise<unknown>).call(this, m, opts);
    } as never);

    await mountShell();
    // Write the body FIRST — it settles the rich editor (its deferred init focuses itself
    // once, exactly as it does for a person who opens a reply and starts typing). The surface
    // mounts deferred (`immediatelyRender: false`), so wait for it within a bounded loop.
    const editor = await replyEditor();
    await act(async () => { typeInto(editor, "Passt."); });
    await settle();

    /* Today's "calm plain text, a button that swaps in an input" was its markup (retired with today's reply by its
       row): Write draws the subject as one line of the head, a field the person writes in place. The claim stands:
       the line holds the FULL subject, the prefix exposed. */
    expect(subjectInput(), "the folded head already drew a subject line").toBeNull();
    await openTheRows();
    const input = subjectInput();
    expect(input, "the reply renders no subject line").not.toBeNull();
    const derived = input!.value;
    expect(derived.startsWith("Re: "), `the derived subject exposes the prefix (${derived})`).toBe(true);

    // Edit it — the whole line is the user's, prefix included.
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, "Thursday works (was: planning)");
      input!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    // No warning chrome: the subject edit is an ordinary act, not a hazard — checked while
    // the editor is still open (a settled send closes it).
    expect(reply().querySelector("[role='alert']")).toBeNull();

    await act(async () => { sendButton().click(); });
    await settle();
    await settle();

    const sends = seen.filter((m) => m.kind === "mail_send");
    expect(sends).toHaveLength(1);
    const payload = sends[0]! as { subject?: string; inReplyTo?: string | null };
    // The edited subject IS the wire's — not re-prefixed, not restored to the derived one.
    expect(payload.subject).toBe("Thursday works (was: planning)");
    // …and the threading anchor rides regardless of what the subject says.
    expect(typeof payload.inReplyTo).toBe("string");
    expect((payload.inReplyTo as string).length).toBeGreaterThan(0);
  });

  it("the edit SURVIVES close-and-reopen — Escape must not un-title the reply", async () => {
    // Review round 1: closing the editor nulls `replyTo` and the retarget effect used to
    // blind-reset the edit while the BODY survived through its own scratch — so Escape
    // silently restored the derived subject. The edit now lives in the per-message meta
    // (`replyMetaKey`) on the body scratch's lifecycle: reopen restores it, a settled send
    // spends it.
    await mountShell();
    const editor = await replyEditor();
    await act(async () => { typeInto(editor, "Passt."); });
    await settle();

    await openTheRows();
    const input = subjectInput()!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, "Kept across a close");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

    // Close (the reply's leave key in its text), then reopen.
    await leaveReply();
    expect(replyText(), "the editor did not close").toBeNull();
    await key("r");
    await replyEditor();
    await openTheRows();
    const shown = subjectInput()?.value;
    expect(shown, "the reopened reply lost its retitled subject").toBe("Kept across a close");
  });

  it("untouched, the wire carries the DERIVED subject — the edit state attaches nothing", async () => {
    const { FixturesAdapter } = await import("@ohmail/testing/adapter");
    const seen: Array<Record<string, unknown>> = [];
    const real = FixturesAdapter.prototype.mutate;
    vi.spyOn(FixturesAdapter.prototype, "mutate").mockImplementation(function (
      this: unknown, m: unknown, opts: unknown,
    ) {
      seen.push(m as Record<string, unknown>);
      return (real as (this: unknown, m: unknown, o: unknown) => Promise<unknown>).call(this, m, opts);
    } as never);

    await mountShell();
    const editor = await replyEditor();
    await openTheRows();
    const shown = subjectInput()!.value;
    await act(async () => { typeInto(editor, "Passt."); });
    await settle();
    await act(async () => { sendButton().click(); });
    await settle();

    const payload = seen.filter((m) => m.kind === "mail_send")[0]! as { subject?: string };
    // The adapter sees the ENRICHED mutation, whose subject is the derivation the line showed —
    // the line on screen and the subject on the wire are one answer.
    expect(payload.subject).toBe(shown);
  });
});

describe("the reply head opens into editable recipients", () => {
  it("is a BUTTON naming the audience; pressing it swaps in prefilled chip rows", async () => {
    await mountShell();
    await replyEditor();
    const head = changePeople();
    expect(head, "the reply head is not a control — recipients are not editable").not.toBeNull();
    /* The head names the audience: today's "Reply to <name>" is the reply's own name in Write ("Reply to <name>", the
       sheet's label), and the folded line beside the press names who it goes to. */
    expect(host!.querySelector('[aria-label^="Reply to "]'), "the reply does not say whom it answers").not.toBeNull();

    await act(async () => { head!.click(); });
    await settle();

    // The head is gone; the rows are up; the To row holds the computed audience as a CHIP
    // whose entry parses to a real address — the prefill is the envelope, not a caption.
    expect(changePeople()).toBeNull();
    const chips = lineHolds("To");
    expect(chips.length).toBeGreaterThan(0);
    const entry = chips[0]!;
    expect(parseRecipients(entry).invalid).toEqual([]);
    // CC AND BCC ARE ALREADY OPEN — no second click (2026-08-27). Opening the stack IS the
    // "change recipients" act, so the blind-copy row is reachable the moment the head is
    // pressed; a toggle here was two clicks about one decision.
    expect(rowInput("Cc"), "the Cc line is not open").not.toBeNull();
    expect(rowInput("Bcc"), "the Bcc line is not open").not.toBeNull();
  });

  it("Enter on the head opens the rows with focus IN the To field, never on the list row", async () => {
    await mountShell();
    await replyEditor();
    const head = changePeople()!;
    await act(async () => { head.focus(); });
    // The browser's own activation: the keydown, then the click it fires when nothing prevented it.
    const press = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    await act(async () => { head.dispatchEvent(press); });
    if (!press.defaultPrevented) await act(async () => { head.click(); });
    // A queued editor focus would take the keys back on the next frame.
    await act(async () => { await new Promise<void>((done) => requestAnimationFrame(() => done())); });
    expect(rowInput("To"), "the rows did not open").not.toBeNull();
    expect(document.activeElement).toBe(rowInput("To"));
    expect(document.activeElement?.closest(".oh-row[data-id]")).toBeNull();
  });

  it("an edited envelope reaches the adapter: recipients added, Bcc typed, all on the mutation", async () => {
    const { FixturesAdapter } = await import("@ohmail/testing/adapter");
    const seen: Array<Record<string, unknown>> = [];
    const real = FixturesAdapter.prototype.mutate;
    vi.spyOn(FixturesAdapter.prototype, "mutate").mockImplementation(function (
      this: unknown, m: unknown, opts: unknown,
    ) {
      seen.push(m as Record<string, unknown>);
      return (real as (this: unknown, m: unknown, o: unknown) => Promise<unknown>).call(this, m, opts);
    } as never);

    await mountShell();
    await replyEditor();
    await act(async () => { changePeople()!.click(); });
    await settle();
    const prefilled = lineHolds("To")[0]!;

    // Add a second To recipient and blind-copy somebody — the Bcc row is already open
    // (no toggle stands between the head press and a blind copy).
    await typeRecipient("To", "extra@example.test");
    await typeRecipient("Bcc", "blind@example.test");

    const editor = await replyEditor();
    await act(async () => { typeInto(editor, "Donnerstag passt."); });
    await settle();
    await act(async () => { sendButton().click(); });
    await settle();

    const sends = seen.filter((m) => m.kind === "mail_send");
    expect(sends, "the send never reached the adapter").toHaveLength(1);
    const payload = sends[0]! as { to?: EmailAddress[]; cc?: EmailAddress[]; bcc?: EmailAddress[] };
    // The edited audience IS the wire: the prefilled recipient survived, the added one rides
    // beside it, and the typed Bcc reaches the mutation the adapter serialises — from here the
    // existing plumbing carries it to the SMTP envelope and never into a header
    // (`packages/core/test/outbound-cc-bcc.test.ts`).
    expect(payload.to?.map((a) => a.address)).toEqual([
      parseRecipients(prefilled).addresses[0]!.address,
      "extra@example.test",
    ]);
    expect(payload.bcc?.map((a) => a.address)).toEqual(["blind@example.test"]);
    expect("cc" in payload).toBe(false);
  });

  it("a letter copied before the server named its Reply-To is asked for once: the head says the address, the answer goes there", async () => {
    const { FixturesAdapter } = await import("@ohmail/testing/adapter");
    const { OhmailEngine } = await import("@ohmail/client-engine");
    const seen: Array<Record<string, unknown>> = [];
    const real = FixturesAdapter.prototype.mutate;
    vi.spyOn(FixturesAdapter.prototype, "mutate").mockImplementation(function (this: unknown, m: unknown, opts: unknown) {
      seen.push(m as Record<string, unknown>);
      return (real as (this: unknown, m: unknown, o: unknown) => Promise<unknown>).call(this, m, opts);
    } as never);
    // Named in the letter's own Cc as well, and under a name that turns what follows it round.
    const visitor = { name: "Vera Frei \u202e", address: "vera@home.example" };
    let eng: InstanceType<typeof OhmailEngine> | null = null;
    const asked = vi.spyOn(OhmailEngine.prototype, "fetchMessage").mockImplementation(async function (this: InstanceType<typeof OhmailEngine>, id: string) {
      eng = this;
      return { state: "ready", message: { ...this.read().get<EngineMessage>("message", id)!, cc: [visitor], replyTo: [visitor] } };
    });

    // The demo holds a saved account draft for giulia's letter. This letter has none: the reply
    // below is a FRESH one, and it follows the late Reply-To like any untouched proposal.
    await mountShell("petra");
    expect(eng!.read().list<EngineDraft>("draft").filter((d) => d.inReplyToMessageId === "petra"), "no account draft answers this letter").toEqual([]);
    const editor = await replyEditor();
    expect(asked).toHaveBeenCalledTimes(1);
    const told = [...reply().querySelectorAll("[data-line='folded'] bdi")].map((part) => part.textContent);
    expect(told).toEqual(["Vera Frei", "vera@home.example"]);
    await act(async () => { typeInto(editor, "Gern."); });
    await settle();
    await act(async () => { sendButton().click(); });
    await settle();
    expect(seen.filter((m) => m.kind === "mail_send").map((m) => m.to)).toEqual([[visitor]]);
  });

  it("the account's saved draft keeps its people when the letter names its Reply-To late: the head and the press say the people the words were written to", async () => {
    const { FixturesAdapter } = await import("@ohmail/testing/adapter");
    const { OhmailEngine } = await import("@ohmail/client-engine");
    const seen: Array<Record<string, unknown>> = [];
    const real = FixturesAdapter.prototype.mutate;
    vi.spyOn(FixturesAdapter.prototype, "mutate").mockImplementation(function (this: unknown, m: unknown, opts: unknown) {
      seen.push(m as Record<string, unknown>);
      return (real as (this: unknown, m: unknown, o: unknown) => Promise<unknown>).call(this, m, opts);
    } as never);
    // The same late answer the fresh reply above follows — but this letter's saved draft was
    // written to its people, and the words it holds are the person's own.
    const visitor = { name: "Vera Frei", address: "vera@home.example" };
    vi.spyOn(OhmailEngine.prototype, "fetchMessage").mockImplementation(async function (this: InstanceType<typeof OhmailEngine>, id: string) {
      return { state: "ready", message: { ...this.read().get<EngineMessage>("message", id)!, cc: [visitor], replyTo: [visitor] } };
    });

    // giulia's letter, whose account row holds saved words addressed to Giulia.
    await mountShell();
    await replyEditor();
    // Nothing typed: the head still says the people the saved words were written to.
    const head = reply().textContent ?? "";
    expect(head).toContain("Giulia Ferrari");
    expect(head).not.toContain("Vera");
    await act(async () => { sendButton().click(); });
    await settle();
    const sends = seen.filter((m) => m.kind === "mail_send");
    expect(sends, "the send never reached the adapter").toHaveLength(1);
    const send = sends[0]! as { to?: EmailAddress[]; cc?: EmailAddress[]; bcc?: EmailAddress[]; body?: string };
    expect(send.to).toEqual([{ name: "Giulia Ferrari", address: "giulia@terracotta-milano.example" }]);
    expect(send.cc).toBeUndefined();
    expect(send.bcc).toBeUndefined();
    expect(send.body).toContain("Buongiorno Giulia");
  });

  it("words the person wrote before the server named its Reply-To keep the audience with them: the head and the press say the people the editor showed", async () => {
    const { FixturesAdapter } = await import("@ohmail/testing/adapter");
    const { OhmailEngine } = await import("@ohmail/client-engine");
    const seen: Array<Record<string, unknown>> = [];
    const real = FixturesAdapter.prototype.mutate;
    vi.spyOn(FixturesAdapter.prototype, "mutate").mockImplementation(function (this: unknown, m: unknown, opts: unknown) {
      seen.push(m as Record<string, unknown>);
      return (real as (this: unknown, m: unknown, o: unknown) => Promise<unknown>).call(this, m, opts);
    } as never);
    // The answer waits: it names a Reply-To only once the person has written their words.
    const visitor = { name: "Vera Frei", address: "vera@home.example" };
    let answer: (() => void) | null = null;
    const asked = vi.spyOn(OhmailEngine.prototype, "fetchMessage").mockImplementation(async function (this: InstanceType<typeof OhmailEngine>, id: string) {
      await new Promise<void>((done) => {
        answer = () => done();
      });
      return { state: "ready", message: { ...this.read().get<EngineMessage>("message", id)!, replyTo: [visitor] } };
    });

    await mountShell();
    const editor = await replyEditor();
    expect(asked).toHaveBeenCalledTimes(1);
    // The person writes while the answer is still out: the save carries the audience with the words.
    await act(async () => { typeInto(editor, "Gern."); });
    await settle();
    // Now the server names the Reply-To — after the words were written and saved.
    await act(async () => { answer!(); });
    await settle();
    const head = reply().textContent ?? "";
    expect(head).toContain("Giulia Ferrari");
    expect(head).not.toContain("Vera");
    await act(async () => { sendButton().click(); });
    await settle();
    expect(seen.filter((m) => m.kind === "mail_send").map((m) => m.to)).toEqual([
      [{ name: "Giulia Ferrari", address: "giulia@terracotta-milano.example" }],
    ]);
  });

  it("a key of a word being composed neither leaves the reply nor sends it, in its text and in its subject", async () => {
    const { FixturesAdapter } = await import("@ohmail/testing/adapter");
    const send = { key: "Enter", ctrlKey: true };
    const mutate = vi.spyOn(FixturesAdapter.prototype, "mutate");
    const sent = () => mutate.mock.calls.filter(([m]) => m.kind === "mail_send").length;
    await mountShell();
    const editor = await replyEditor();
    await act(async () => { typeInto(editor, "Gern."); });
    await openTheRows();
    await settle();
    const press = async (field: HTMLElement, init: KeyboardEventInit, code?: number): Promise<void> => {
      const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
      if (code !== undefined) Object.defineProperty(event, "keyCode", { value: code });
      await act(async () => { field.focus(); field.dispatchEvent(event); });
      await settle();
    };
    for (const field of [() => replyText()!, () => subjectInput()!])
      for (const chord of [{ key: "Escape" }, send]) {
        await press(field(), { ...chord, isComposing: true });
        await press(field(), chord, 229);
        expect({ open: replyText() !== null, sent: sent() }, JSON.stringify(chord)).toEqual({ open: true, sent: 0 });
      }
    // The same chord sends once no word is being composed.
    await press(subjectInput()!, send);
    expect(sent()).toBe(1);
  });

  it.each([
    ["Send", { key: "Enter", ctrlKey: true }],
    ["Send and Done", { key: "Enter", ctrlKey: true, shiftKey: true }],
  ])("while a word is composed no key leaves the reply or sends it, and %s works again when the word is finished", async (_name, send) => {
    const { FixturesAdapter } = await import("@ohmail/testing/adapter");
    const mutate = vi.spyOn(FixturesAdapter.prototype, "mutate");
    const sent = () => mutate.mock.calls.filter(([m]) => m.kind === "mail_send").length;
    await mountShell();
    const editor = await replyEditor();
    await act(async () => { typeInto(editor, "Gern."); });
    await openTheRows();
    await settle();
    const press = async (field: HTMLElement, init: KeyboardEventInit, code?: number): Promise<void> => {
      const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
      if (code !== undefined) Object.defineProperty(event, "keyCode", { value: code });
      await act(async () => { field.focus(); field.dispatchEvent(event); });
      await settle();
    };
    const compose = async (field: HTMLElement, type: string): Promise<void> => {
      await act(async () => { field.dispatchEvent(new CompositionEvent(type, { bubbles: true, data: "" })); });
    };
    for (const field of [() => subjectInput()!, () => replyText()!]) {
      await act(async () => { field().focus(); });
      await compose(field(), "compositionstart");
      for (const chord of [{ key: "Escape" }, send]) {
        await press(field(), { ...chord, isComposing: true });
        await press(field(), chord, 229);
        expect({ open: replyText() !== null, sent: sent() }, JSON.stringify(chord)).toEqual({ open: true, sent: 0 });
      }
      await compose(field(), "compositionend");
    }
    await press(replyText()!, send);
    expect(sent()).toBe(1);
  });

  it("a letter whose Reply-To can be read two ways says that the author is answered, until the people are changed", async () => {
    const { OhmailEngine } = await import("@ohmail/client-engine");
    vi.spyOn(OhmailEngine.prototype, "fetchMessage").mockImplementation(async function (this: InstanceType<typeof OhmailEngine>, id: string) {
      return { state: "ready", message: { ...this.read().get<EngineMessage>("message", id)!, replyTo: [], replyToUnclear: true } };
    });
    await mountShell();
    await replyEditor();
    const said = () => reply().textContent!.includes("The reply address in this message can't be read clearly.");
    expect(said()).toBe(true);
    await act(async () => { changePeople()!.click(); });
    await settle();
    expect(said()).toBe(false);
  });

  it("the edit dies with the editor — reopening computes the audience afresh", async () => {
    await mountShell();
    await replyEditor();
    await act(async () => { changePeople()!.click(); });
    await settle();
    await typeRecipient("To", "extra@example.test");

    await leaveReply();
    await key("r");
    await replyEditor();

    // A fresh head, not the abandoned edit: an envelope edited for one reply must never
    // address the next one.
    expect(changePeople(), "the editor reopened without its head").not.toBeNull();
    expect(rowInput("To")).toBeNull();
  });
});

/* ══ the folded head of a SAVED audience — every entry the parent does not propose wears its address ══ */

describe("the folded head of a saved audience", () => {
  /** The head's folded line: the names, and the address wherever a name alone cannot tell. */
  const foldedLine = (): string =>
    reply().querySelector<HTMLElement>("[data-line='folded']")?.textContent ?? "";

  it("an outside Reply-To wearing the author's own name shows its address once the letter stops naming it", async () => {
    const { OhmailEngine } = await import("@ohmail/client-engine");
    // The name the answer was written to and the name the parent proposes are one and the same:
    // only the address tells the two apart. The report's collision, letter by letter.
    const visitor = { name: "Petra Wyss", address: "outside@example.org" };
    let named = true;
    const asked = vi.spyOn(OhmailEngine.prototype, "fetchMessage").mockImplementation(
      async function (this: InstanceType<typeof OhmailEngine>, id: string) {
        return {
          state: "ready",
          message: { ...this.read().get<EngineMessage>("message", id)!, ...(named ? { replyTo: [visitor] } : {}) },
        };
      },
    );
    // A letter no saved draft answers: a saved draft with words keeps its own people.
    await mountShell("petra");
    const editor = await replyEditor();
    // While the letter names the Reply-To, the head already tells the address beside the name.
    expect(foldedLine()).toContain("outside@example.org");
    await act(async () => { typeInto(editor, "Gern."); });
    await settle();
    // The words stand saved under the audience they were shown. Now the server reports no Reply-To.
    named = false;
    await mountShell("petra");
    await replyEditor();
    expect(asked, "the second opening never asked the server").toHaveBeenCalledTimes(2);
    const after = foldedLine();
    expect(after).toContain("Petra Wyss");
    expect(after, "a saved entry the parent no longer proposes wears its address").toContain("outside@example.org");
  });

  it("unchanged, the folded head still names the person and keeps her address folded away", async () => {
    await mountShell();
    await replyEditor();
    const line = foldedLine();
    expect(line).toContain("Giulia Ferrari");
    expect(line, "nobody saved or edited: everybody is in the proposal, nothing on screen changes").not.toContain(
      "giulia@terracotta-milano.example",
    );
  });

  it("an added Cc keeps its address when the letter proposes no Cc at all", async () => {
    const { DEMO_STORAGE_OWNER } = await import("@ohmail/app-logic/storage/storage-owner");
    const { writeReplyDraft, writeReplyMeta } = await import("@ohmail/app-logic/writing/mail-send");
    // A reply saved under the demo account's partition with a Cc added; the letter itself proposes nobody to copy.
    expect(writeReplyDraft("giulia", { text: "Gern.", html: "" }, DEMO_STORAGE_OWNER)).toBe(true);
    expect(
      writeReplyMeta(
        "giulia",
        {
          envelope: {
            mailboxId: "lichtgrat",
            subject: "Re: Glaze order #2214 🎉",
            to: [addr("giulia@terracotta-milano.example", "Giulia Ferrari")],
            cc: [addr("reto@post.example", "Ret Oto")],
            bcc: [],
          },
        },
        DEMO_STORAGE_OWNER,
      ),
    ).toBe(true);
    await mountShell();
    await replyEditor();
    const line = foldedLine();
    expect(line, "the saved Cc never reached the head").toContain("Cc");
    expect(line).toContain("Ret Oto");
    expect(line, "a saved Cc the parent does not propose wears its address").toContain("reto@post.example");
  });
});
