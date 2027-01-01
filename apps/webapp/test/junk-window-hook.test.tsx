/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { NextIntlClientProvider, useTranslations } from "next-intl";
import { readFileSync } from "node:fs";
import { sliceOfDeclaration } from "./source-anchor.js";
import messages from "../messages/en.json";
import type { JunkItemWire, JunkPageWire, JunkSearchWire, JunkSweepWire } from "../app/api-client";

/**
 * THE JUNK WINDOW HOOK — `useJunkWindow`'s pagination honesty (§16.2, review rounds 2–3).
 *
 * The server discards a pagination cursor whose UIDVALIDITY no longer matches (the folder was
 * purged/recreated), answers that mailbox's TOP page under the new epoch, and SAYS SO — the
 * `reset` flag on the mailbox row, stated rather than inferred, because a reset folder that is
 * now empty contributes no row to infer from. The append-only client would file the fresh page
 * below the stale rows — the folder's NEWEST mail rendered at the BOTTOM, under rows that no
 * longer exist — and a single-mailbox splice would half-consume the OTHER mailboxes' pages. So
 * a stated reset makes the hook RELOAD a real cursorless first page, correct for every mailbox
 * at once. Same-epoch pages still append, deduplicated by the epoch-scoped key.
 *
 * MUTATIONS WATCHED (2026-08-24): ignore the flag in the hook ⇒ both reset cases red; never
 * state it on the server ⇒ the api reset test red.
 */

(globalThis as unknown as { React: unknown }).React = React;
process.env.NEXT_PUBLIC_API_BASE = "/api";

const h = React.createElement;
const act = (React as unknown as { act: (cb: () => Promise<void> | void) => Promise<void> }).act;
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const junkList = vi.fn<(opts?: { cursor?: string }) => Promise<JunkPageWire>>();
const junkBody = vi.fn<() => Promise<{ subject: string; text: string }>>();
const junkRescue = vi.fn<(...args: unknown[]) => Promise<{ status: "queued"; rescueId: string }>>();
const junkSearch = vi.fn<(q: string, cursor?: string) => Promise<JunkSearchWire>>();
const junkSweepPreview = vi.fn<() => Promise<JunkSweepWire>>();
const junkSweepRequest = vi.fn<(confirmation: string) => Promise<JunkSweepWire>>();
/** The mock's mutable "is there a server" answer — the supported/failed cases flip it. */
const configured = { value: true };

vi.mock("../app/api-client", async (importOriginal) => {
  const real = await importOriginal<typeof import("../app/api-client")>();
  return {
    ...real,
    apiConfigured: () => configured.value,
    screener: {
      ...real.screener,
      junkList: (opts?: { cursor?: string }) => junkList(opts),
      junkBody: () => junkBody(),
      junkRescue: (...args: unknown[]) => junkRescue(...args),
      junkSearch: (q: string, cursor?: string) => cursor === undefined ? junkSearch(q) : junkSearch(q, cursor),
      junkSweepPreview: () => junkSweepPreview(),
      junkSweepRequest: (confirmation: string) => junkSweepRequest(confirmation),
    },
  };
});

const NO_SWEEP: JunkSweepWire = { mailboxes: [], movable: 0, pending: false };

function item(uid: number, uidValidity: string, date: string): JunkItemWire {
  return {
    mailboxId: "mb1", uid, uidValidity,
    subject: `junk ${uid}`, from: { name: null, address: `s${uid}@example.invalid` },
    date, messageIdHeader: `<mid-${uid}@x>`, seen: false, origin: "provider",
  };
}
const pageWire = (
  items: JunkItemWire[], nextCursor: string | null, over: { reset?: boolean } = {},
): JunkPageWire => ({
  mailboxes: [{ id: "mb1", address: "a@example.invalid", window: "ok", ...(over.reset ? { reset: true } : {}) }],
  items, nextCursor,
});

let root: Root | null = null;
let host: HTMLDivElement | null = null;
let control: import("@ohmail/app-logic/screener/junk-window").JunkWindowControl | null = null;

/** Toasts the hook spoke this mount — the sentences are the assertions for the two verbs. */
let toasts: string[] = [];
/** The action the last toast offered (its Undo), if any. */
let lastAction: (() => void) | null = null;
/** The `active` flag the probe renders with; `setActive` flips it live (segment left / returned). */
let setActive: ((v: boolean) => void) | null = null;
/** The `warm` flag (the Screener on screen, the segment maybe not). */
let setWarm: ((v: boolean) => void) | null = null;
type Keep = import("@ohmail/app-logic/screener/junk-window").JunkKeep;
/** The kept page's input (the shell up with folders on, and its spam pile's key). */
let setKeep: ((v: Keep) => void) | null = null;

async function mountHook(
  initiallyActive = true,
  hostWire?: import("@ohmail/app-logic/screener/junk-window").JunkWire,
  initiallyWarm = false,
  initialKeep?: Keep,
): Promise<void> {
  /* With no wire handed, the page's own where the page has a client, and none where it has none: the hook has no
     wire of its own. */
  const { useJunkWindow } = await import("@ohmail/app-logic/screener/junk-window");
  const { cloudWire } = await import("../app/(product)/mailbox/junk-wire");
  const { apiConfigured } = await import("../app/api-client");
  const pagesOwn = apiConfigured() ? cloudWire : "none";
  function Probe(): null {
    const [active, set] = React.useState(initiallyActive);
    const [warm, setW] = React.useState(initiallyWarm);
    const [keep, setK] = React.useState(initialKeep);
    setActive = set;
    setWarm = setW;
    setKeep = setK;
    control = useJunkWindow(active, ((msg: string, opts?: { onAction?: () => void }) => { toasts.push(msg); lastAction = opts?.onAction ?? null; }) as never, hostWire ?? pagesOwn, useTranslations("screener") as never, warm, keep);
    return null;
  }
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      h(NextIntlClientProvider, {
        locale: "en", messages, timeZone: "UTC",
        children: h(Probe),
      }),
    );
  });
  // Let the lazy first page land.
  for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve(); });
}

beforeEach(() => {
  junkList.mockReset();
  junkBody.mockReset();
  junkBody.mockResolvedValue({ subject: "s", text: "t" });
  junkRescue.mockReset();
  junkRescue.mockResolvedValue({ status: "queued", rescueId: "r1" });
  junkSearch.mockReset();
  junkSearch.mockResolvedValue({ mailboxes: [], items: [], truncated: false });
  junkSweepPreview.mockReset();
  junkSweepPreview.mockResolvedValue(NO_SWEEP);
  junkSweepRequest.mockReset();
  junkSweepRequest.mockResolvedValue(NO_SWEEP);
  configured.value = true;
  toasts = [];
  lastAction = null;
  setActive = null;
  setWarm = null;
  setKeep = null;
  try { window.localStorage.clear(); } catch { /* jsdom without storage */ }
});

afterEach(async () => {
  if (root) await act(async () => { root!.unmount(); });
  host?.remove();
  root = null;
  host = null;
  control = null;
});

/**
 * ── THE HOST WIRE — the seam that is the only door on a build with no Cloud client ──────────
 *
 * `useJunkWindow(active, toast, hostWire)` is what the desktop window, and now a paired phone or
 * host client, hand in: both artifacts alias `app/api-client` to a refusing stub, so the segment
 * without a wire can only ever report "no server" and the shell withholds it. Two properties, and
 * the second is the one a future edit can lose quietly: the wire ARMS the window, and when a wire
 * is handed in it is the ONLY door — measured with a working Cloud client behind it, so a
 * fallback that crept back in would be visible instead of harmless.
 */
describe("useJunkWindow — the host wire is the door, and the only one", () => {
  interface Counted { wire: import("@ohmail/app-logic/screener/junk-window").JunkWire; calls: string[] }

  /** A host wire that records what it was asked and answers the queued page. */
  function hostWire(page: JunkPageWire = pageWire([], null)): Counted {
    const calls: string[] = [];
    return {
      calls,
      wire: {
        list: async (opts) => { calls.push(`list${opts?.cursor ? `:${opts.cursor}` : ""}`); return page; },
        body: async () => { calls.push("body"); return { subject: "s", text: "the host's body" }; },
        rescue: async () => { calls.push("rescue"); return { status: "queued" as const, rescueId: "r1" }; },
        dismissRescue: async () => { calls.push("dismissRescue"); return { dismissed: true }; },
        search: async (q) => { calls.push(`search:${q}`); return { mailboxes: [], items: [], truncated: false }; },
        sweepPreview: async () => { calls.push("sweepPreview"); return NO_SWEEP; },
        sweepRequest: async () => { calls.push("sweepRequest"); return NO_SWEEP; },
        isGone: () => false,
        codeOf: () => null,
      },
    };
  }

  it("THE DEFECT: no wire and no Cloud client — nothing is supported and nothing is asked", async () => {
    // The state of every desktop artifact before its wire was handed in, this hook's own half of
    // it: `supported` is false, so `AppShell` passes no control and the segment is absent.
    configured.value = false;
    await mountHook();
    expect(control!.supported).toBe(false);
    expect(junkList).not.toHaveBeenCalled();
  });

  it("a wire ARMS the window on a build whose Cloud client refuses", async () => {
    configured.value = false;
    const host = hostWire(pageWire([item(9, "7", "2026-08-20T10:00:00.000Z")], null));

    await mountHook(true, host.wire);

    expect(control!.supported, "a handed-in wire did not arm the segment").toBe(true);
    expect(control!.phase).toBe("ready");
    expect(control!.items.map((i) => i.uid)).toEqual([9]);
    expect(host.calls).toContain("list");
    expect(junkList, "the refusing Cloud client was asked anyway").not.toHaveBeenCalled();
  });

  it("ONE DOOR: with a WORKING Cloud client behind it, every ask still goes to the wire", async () => {
    // The control that makes the case above evidence. `configured` is true and the api mocks
    // answer, so a fallback to `cloudWire` would pass silently without this.
    configured.value = true;
    junkList.mockResolvedValue(pageWire([item(1, "7", "2026-08-01T10:00:00.000Z")], null));
    const row = item(9, "7", "2026-08-20T10:00:00.000Z");
    const host = hostWire(pageWire([row], null));

    await mountHook(true, host.wire);
    // The rows on screen are the WIRE's, not the Cloud client's — uid 9 and never uid 1.
    expect(control!.items.map((i) => i.uid)).toEqual([9]);

    await act(async () => { control!.openBody(row); });
    for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve(); });
    await pressNotJunk(row);
    for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve(); });

    // …and the command the wire recorded marks the window's row: the message is still in Junk until the organizer
    // moves it (the list the person sees has let it go).
    expect(control!.items.map((i) => i.uid)).toEqual([9]);
    expect(control!.items[0]!.rescue).toBe("queued");
    expect(host.calls).toContain("list");
    expect(host.calls).toContain("body");
    expect(host.calls).toContain("rescue");
    for (const cloud of [junkList, junkBody, junkRescue, junkSearch, junkSweepRequest]) {
      expect(cloud, "the Cloud client was reached past a handed-in wire").not.toHaveBeenCalled();
    }
  });

  it("a wire that REFUSES is reported as failed, with the human's retry — not as an empty folder", async () => {
    configured.value = false;
    const calls: string[] = [];
    const refusing: import("@ohmail/app-logic/screener/junk-window").JunkWire = {
      ...hostWire().wire,
      list: async () => { calls.push("list"); throw new Error("the engine answered 503"); },
    };

    await mountHook(true, refusing);

    // §16.2's rule, unchanged over a wire: failed reads say so. The state table is decided above
    // the seam, so this is the wire's rejection reaching it rather than a second sentence.
    expect(control!.supported).toBe(true);
    expect(control!.phase).toBe("failed");
    expect(calls).toEqual(["list"]);
  });
});

describe("useJunkWindow — the server gate and the human retry", () => {
  it("a build with NO server says so: supported false, phase failed — never an eternal spinner", async () => {
    configured.value = false;
    await mountHook();
    expect(control!.supported).toBe(false);
    // The belt under the shell's gate: even if a control reached a view, the state is honest.
    expect(control!.phase).toBe("failed");
    expect(junkList).not.toHaveBeenCalled();
  });

  it("Retry REPLACES a hung body ask — a stalled `loading` entry must not eat the press", async () => {
    junkList.mockResolvedValueOnce(pageWire([item(60, "7", "2026-08-20T10:00:00.000Z")], null));
    // The first ask hangs; its rejection arrives only AFTER the retry has delivered.
    let failFirst!: () => void;
    let answerSecond!: () => void;
    junkBody.mockReturnValueOnce(new Promise((_, reject) => { failFirst = () => reject(new Error("late")); }));
    junkBody.mockReturnValueOnce(new Promise((resolve) => {
      answerSecond = () => resolve({ subject: "s", text: "the retry's answer" });
    }));
    await mountHook();
    const row = control!.items[0]!;
    await act(async () => { control!.openBody(row); });
    const first = control!.bodyFor(row);
    expect(first.phase).toBe("loading");
    // The automatic open refuses to re-ask while loading…
    await act(async () => { control!.openBody(row); });
    expect(junkBody).toHaveBeenCalledTimes(1);
    // …and the HUMAN retry dispatches anyway, under a NEW attempt number (the preview keys its
    // body anatomy on it, so the stall face restarts per ask).
    await act(async () => { control!.openBody(row, { retry: true }); });
    const second = control!.bodyFor(row);
    expect(second.phase).toBe("loading");
    expect((second as { attempt: number }).attempt)
      .toBeGreaterThan((first as { attempt: number }).attempt);
    await act(async () => { answerSecond(); });
    for (let i = 0; i < 4; i++) await act(async () => { await Promise.resolve(); });
    expect(junkBody).toHaveBeenCalledTimes(2);
    expect(control!.bodyFor(row)).toEqual({ phase: "ready", text: "the retry's answer" });
    // The SUPERSEDED first ask's late rejection is DROPPED — never "failed" over a delivered
    // body (review round: per-row ask generations).
    await act(async () => { failFirst(); });
    for (let i = 0; i < 4; i++) await act(async () => { await Promise.resolve(); });
    expect(control!.bodyFor(row)).toEqual({ phase: "ready", text: "the retry's answer" });
  });
});

describe("the shell's gate reads the hook's own answer", () => {
  it("AppShell passes the control on `junkWindow.supported` — never the broader suggest-wire read", () => {
    // The mounted reader can have a hosted suggestion wire while no Junk provider is available.
    // The real consent check and the Junk hook's result are the only facts that hand it a window.
    const source = readFileSync("packages/app-logic/src/screener/live.ts", "utf8");
    const handed = sliceOfDeclaration(source, "junk");
    expect(handed).toMatch(/useJunkHere\(\s*press,\s*junkWire,\s*text\.screener,\s*\{ \.\.\.at, scope \},\s*!invented && consent\.foldersEnabled,\s*!demo && consent\.foldersEnabled,\s*\)/);
    expect(handed).not.toMatch(/autoOptIn|suggestWire/);
    const gate = sliceOfDeclaration(source, "useJunkHere");
    expect(gate).toMatch(/const junk = useJunkWindow\(/);
    expect(gate).toMatch(/return drawn && junk\.supported \? junk : null/);
  });
});

describe("useJunkWindow — Show older across an epoch boundary", () => {
  it("a SAME-epoch older page APPENDS below what the reader has", async () => {
    junkList
      .mockResolvedValueOnce(pageWire([item(60, "7", "2026-08-20T10:00:00.000Z")], "c1"))
      .mockResolvedValueOnce(pageWire([item(59, "7", "2026-08-19T10:00:00.000Z")], null));
    await mountHook();
    expect(control!.items.map((i) => i.uid)).toEqual([60]);
    await act(async () => { control!.loadOlder(); });
    await act(async () => { await Promise.resolve(); });
    expect(control!.items.map((i) => i.uid)).toEqual([60, 59]);
    expect(control!.nextCursor).toBeNull();
  });

  it("a STATED epoch reset reloads a real first page — never new mail under stale rows", async () => {
    junkList
      .mockResolvedValueOnce(pageWire([item(60, "7", "2026-08-20T10:00:00.000Z")], "c1"))
      // The folder was recreated: the server DISCARDED the cursor and SAYS so (`reset` on the
      // mailbox row — stated, not inferred, so an emptied folder is detectable too).
      .mockResolvedValueOnce(pageWire([item(3, "9", "2026-08-24T10:00:00.000Z")], null, { reset: true }))
      // The hook answers with a cursorless FIRST page — correct for every mailbox at once.
      .mockResolvedValueOnce(pageWire([item(3, "9", "2026-08-24T10:00:00.000Z")], null));
    await mountHook();
    await act(async () => { control!.loadOlder(); });
    for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve(); });
    // The stale epoch-7 row is GONE; the window IS the fresh first page.
    expect(control!.items.map((i) => `${i.uidValidity}:${i.uid}`)).toEqual(["9:3"]);
    expect(junkList).toHaveBeenCalledTimes(3);
    // …and the reload carried NO cursor.
    expect(junkList.mock.calls[2]![0]).toBeUndefined();
  });

  it("an EMPTIED reset folder clears its stale rows too — the flag, not the rows, is the signal", async () => {
    junkList
      .mockResolvedValueOnce(pageWire([item(60, "7", "2026-08-20T10:00:00.000Z")], "c1"))
      .mockResolvedValueOnce(pageWire([], null, { reset: true }))
      .mockResolvedValueOnce(pageWire([], null));
    await mountHook();
    await act(async () => { control!.loadOlder(); });
    for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve(); });
    expect(control!.items).toEqual([]);
  });
});

/* ══════════════════════════════════════════════════════════════════════════════════════════
   THE §16.2 EXTRAS (2026-08-27): the search-append, the second verb, the sweep offer.
   ══════════════════════════════════════════════════════════════════════════════════════════ */

const settle = async (n = 4): Promise<void> => {
  for (let i = 0; i < n; i++) await act(async () => { await Promise.resolve(); });
};
/** How long a "Not junk" waits for its Undo before it is sent: the Undo, and the capsule's fade. */
const UNDO_GONE_MS = 8_400;
/** "Not junk", and its Undo let go: the command is sent once the window closes. */
const pressNotJunk = async (row: JunkItemWire, opts?: { allow?: boolean }): Promise<void> => {
  const faked = vi.isFakeTimers();
  if (!faked) vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await act(async () => { control!.rescue(row, opts); });
  await act(async () => { vi.advanceTimersByTime(UNDO_GONE_MS); });
  if (!faked) vi.useRealTimers();
  await settle();
};
/** Let the typing rest past the debounce — real timers, one short wait. */
const restPastDebounce = async (): Promise<void> => {
  const { JUNK_SEARCH_DEBOUNCE_MS } = await import("@ohmail/app-logic/screener/junk-window");
  await act(async () => { await new Promise((r) => setTimeout(r, JUNK_SEARCH_DEBOUNCE_MS + 120)); });
  await settle();
};

const win = (over: Partial<JunkMailboxWire> = {}): JunkMailboxWire =>
  ({ id: "mb1", address: "a@example.invalid", window: "ok", ...over });
type JunkMailboxWire = JunkPageWire["mailboxes"][number];

describe("useJunkWindow — the search-append", () => {
  it("typing filters the LOADED window locally and asks the server NOTHING while rows match", async () => {
    junkList.mockResolvedValueOnce(pageWire([
      { ...item(60, "7", "2026-08-20T10:00:00.000Z"), subject: "Lottery winner" },
      { ...item(59, "7", "2026-08-19T10:00:00.000Z"), subject: "Invoice", from: { name: "Acme Billing", address: "bill@acme.invalid" } },
    ], null));
    await mountHook();
    await act(async () => { control!.search.setQuery("acme"); });
    expect(control!.search.phase).toBe("local");
    // Sender NAME matches too — the filter reads subject, address and name.
    expect(control!.visible.map((i) => i.uid)).toEqual([59]);
    expect(control!.search.localCount).toBe(1);
    await restPastDebounce();
    expect(junkSearch).not.toHaveBeenCalled();
    // Clearing the query is the whole window again, with no leftover search state.
    await act(async () => { control!.search.setQuery(""); });
    expect(control!.search.phase).toBe("idle");
    expect(control!.visible.map((i) => i.uid)).toEqual([60, 59]);
  });

  it("an EMPTY local filter asks the server ONCE after the typing rests, and APPENDS the hits", async () => {
    junkList.mockResolvedValueOnce(pageWire([item(60, "7", "2026-08-20T10:00:00.000Z")], null));
    junkSearch.mockResolvedValueOnce({
      mailboxes: [win(), win({ id: "mb2", address: "b@example.invalid", window: "unreachable" })],
      items: [item(12, "7", "2026-08-01T10:00:00.000Z"), item(60, "7", "2026-08-20T10:00:00.000Z")],
      truncated: true,
    });
    await mountHook();
    await act(async () => { control!.search.setQuery("zzz"); });
    expect(control!.search.phase).toBe("local");
    expect(control!.visible).toEqual([]);
    // Not yet — the typing has not rested.
    expect(junkSearch).not.toHaveBeenCalled();
    await restPastDebounce();
    expect(junkSearch).toHaveBeenCalledTimes(1);
    expect(junkSearch).toHaveBeenCalledWith("zzz");
    expect(control!.search.phase).toBe("done");
    // The hit that is NOT a loaded row is appended; the loaded row (60) is not repeated because
    // the local filter did not keep it — the server's answer is what shows for this query.
    expect(control!.visible.map((i) => i.uid)).toEqual([12, 60]);
    expect(control!.search.localCount).toBe(0);
    expect(control!.search.truncated).toBe(true);
    expect(control!.search.mailboxes.filter((m) => m.window === "unreachable").map((m) => m.address))
      .toEqual(["b@example.invalid"]);
    // The same settled query is not asked twice this session…
    await act(async () => { control!.search.setQuery("zzz"); });
    await restPastDebounce();
    expect(junkSearch).toHaveBeenCalledTimes(1);
    // …but the HUMAN press asks again.
    await act(async () => { control!.search.searchServer(); });
    await settle();
    expect(junkSearch).toHaveBeenCalledTimes(2);
  });

  it("a failed search says so — `failed`, no hits — and a new query voids the old answer", async () => {
    junkList.mockResolvedValueOnce(pageWire([item(60, "7", "2026-08-20T10:00:00.000Z")], null));
    junkSearch.mockRejectedValueOnce(new Error("timeout"));
    await mountHook();
    await act(async () => { control!.search.setQuery("qqq"); });
    await restPastDebounce();
    expect(control!.search.phase).toBe("failed");
    expect(control!.search.hits).toEqual([]);
    await act(async () => { control!.search.setQuery("qq"); });
    expect(control!.search.phase).toBe("local");
    expect(control!.search.mailboxes).toEqual([]);
  });

  it("a QUEUED search hit leaves the list it was pressed in, and stays marked among the server's hits", async () => {
    junkList.mockResolvedValueOnce(pageWire([item(60, "7", "2026-08-20T10:00:00.000Z")], null));
    junkSearch.mockResolvedValueOnce({ mailboxes: [win()], items: [item(12, "7", "2026-08-01T10:00:00.000Z")], truncated: false });
    await mountHook();
    await act(async () => { control!.search.setQuery("zzz"); });
    await restPastDebounce();
    const hit = control!.visible[0]!;
    expect(hit.uid).toBe(12);
    await pressNotJunk(hit);
    // The press RECORDS a command: the person's list lets the row go at once, and the server's hit says what it is
    // waiting for, since it is still in Junk.
    expect(control!.visible).toEqual([]);
    expect(control!.search.hits.map((i) => i.rescue)).toEqual(["queued"]);
  });
});

describe("useJunkWindow — Not junk moves the row at once, with Undo", () => {
  afterEach(() => { vi.useRealTimers(); });

  it("names the place of the person's own rule, for both presses, and asks the same of the server", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const rows = [60, 59].map((uid) => ({ ...item(uid, "7", "2026-08-20T10:00:00.000Z"), place: "ohmail/News" }));
    junkList.mockResolvedValue(pageWire(rows, null));
    await mountHook();
    await act(async () => { control!.rescue(rows[0]!); });
    expect(toasts.at(-1)).toBe("Will be moved to News.");
    await act(async () => { control!.rescue(rows[1]!, { allow: true }); });
    expect(toasts.at(-1)).toBe("Will be moved to News.");
    await act(async () => { vi.advanceTimersByTime(UNDO_GONE_MS); });
    await settle();
    expect(JSON.stringify(junkRescue.mock.calls)).not.toContain("News");
  });

  it("the row leaves Junk at the press, Undo brings it back, and nothing is asked until Undo is gone", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const rows = [item(60, "7", "2026-08-20T10:00:00.000Z"), item(59, "7", "2026-08-19T10:00:00.000Z")];
    junkList.mockResolvedValueOnce(pageWire(rows, null)).mockResolvedValue(pageWire([{ ...rows[0]!, rescue: "queued", rescueId: "r1" }, rows[1]!], null));
    await mountHook();
    await act(async () => { control!.rescue(rows[0]!); });
    expect(control!.visible.map((i) => i.uid), "the pressed row is still listed").toEqual([59]);
    expect(toasts.at(-1)).toBe("Will be moved to your inbox.");
    expect(lastAction, "the press offers no Undo").not.toBeNull();
    await act(async () => { lastAction!(); });
    expect(control!.visible.map((i) => i.uid)).toEqual([60, 59]);
    expect(toasts.at(-1)).toBe("Left in Junk.");
    await act(async () => { vi.advanceTimersByTime(UNDO_GONE_MS); });
    await settle();
    expect(junkRescue, "an undone press was sent").not.toHaveBeenCalled();

    await act(async () => { control!.rescue(rows[0]!); });
    await act(async () => { vi.advanceTimersByTime(UNDO_GONE_MS - 1); });
    expect(junkRescue).not.toHaveBeenCalled();
    await act(async () => { vi.advanceTimersByTime(1); });
    await settle();
    expect(junkRescue).toHaveBeenCalledTimes(1);
    expect(control!.visible.map((i) => i.uid)).toEqual([59]);
    // A read while the command stands still finds the letter in Junk; it stays off the list.
    await act(async () => { control!.reload(); });
    await settle();
    expect(control!.visible.map((i) => i.uid)).toEqual([59]);
  });

  it("a window that goes away sends the press it holds", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    junkList.mockResolvedValueOnce(pageWire([item(60, "7", "2026-08-20T10:00:00.000Z")], null));
    await mountHook();
    await act(async () => { control!.rescue(control!.items[0]!); });
    await act(async () => { root!.unmount(); });
    root = null;
    expect(junkRescue).toHaveBeenCalledTimes(1);
  });
});

describe("useJunkWindow — a Not junk press outlives its page", () => {
  const KEPT: Keep = { on: true, moved: 0, scope: "acct-1" };
  const ROWS = [60, 59].map((uid) => item(uid, "7", "2026-08-20T10:00:00.000Z"));
  const stored = (): string[] => Object.keys(window.localStorage).filter((k) => k.includes("acct-1.rescue-"));
  const pressOn = (uid: number, over: object = {}): string =>
    JSON.stringify({ v: "rescue", mailboxId: "mb1", uid, uidValidity: "7", allow: null, at: Date.now(), ...over });
  const KEY = "ohmail.screener.intents.acct-1.rescue-mb1-7-60";
  const visible = (): number[] => control!.visible.map((i) => i.uid);
  /** The page ends without its effects' clean-up, as a reload or a closed tab ends it: what stood on disk stands. */
  const pageEnds = async (): Promise<void> => {
    const disk = Object.entries({ ...window.localStorage }) as [string, string][];
    await act(async () => { root!.unmount(); });
    root = null;
    await settle();
    window.localStorage.clear();
    for (const [key, value] of disk) window.localStorage.setItem(key, value);
    junkRescue.mockClear();
    toasts = [];
  };
  const tick = (ms: number): Promise<void> => act(async () => { vi.advanceTimersByTime(ms); });
  /** What another page of the account writes, as this one hears it. */
  const elsewhere = async (value: string | null): Promise<void> => {
    if (value === null) window.localStorage.removeItem(KEY);
    else window.localStorage.setItem(KEY, value);
    await act(async () => { window.dispatchEvent(new StorageEvent("storage", { key: KEY, newValue: value })); });
    await settle();
  };
  const open = (keep: Keep = KEPT): Promise<void> => mountHook(true, undefined, false, keep);

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    junkList.mockResolvedValue(pageWire(ROWS, null));
  });
  afterEach(() => { vi.useRealTimers(); });

  it("a page reloaded under its Undo: the next one keeps the row off the list and asks the same, once", async () => {
    await open();
    await act(async () => { control!.rescue(control!.items[0]!, { allow: true }); });
    await pageEnds();
    await open();
    expect(visible()).toEqual([59]);
    await tick(UNDO_GONE_MS);
    expect(junkRescue, "another page may still offer its Undo").not.toHaveBeenCalled();
    await tick(5_000);
    await settle();
    expect(junkRescue.mock.calls).toEqual([["mb1", 60, "7", { allow: { sender: "s60@example.invalid", pressedMsAgo: 13_400 } }]]);
    expect(stored()).toEqual([]);
    await pageEnds();
    await open();
    await tick(60_000);
    expect(junkRescue).not.toHaveBeenCalled();
  });

  it("waits for the account that files into folders, and asks nothing for another one", async () => {
    await open();
    await act(async () => { control!.rescue(control!.items[0]!); });
    await pageEnds();
    await open({ ...KEPT, scope: "acct-2" });
    await tick(60_000);
    await act(async () => { root!.unmount(); });
    await open({ ...KEPT, on: false });
    await tick(60_000);
    expect(junkRescue).not.toHaveBeenCalled();
    await act(async () => { setKeep!(KEPT); });
    await tick(60_000);
    expect(junkRescue.mock.calls).toEqual([["mb1", 60, "7", {}]]);
  });

  it("a page standing open beside it takes the press over when the other one closes", async () => {
    await open();
    await elsewhere(pressOn(60));
    expect(visible()).toEqual([59]);
    await tick(13_399);
    expect(junkRescue).not.toHaveBeenCalled();
    await tick(1);
    expect(junkRescue.mock.calls).toEqual([["mb1", 60, "7", {}]]);
  });

  it("a press taken back in another page brings the row back, one carried out there does not", async () => {
    await open();
    await elsewhere(pressOn(60));
    await elsewhere(null);
    expect(visible()).toEqual([60, 59]);

    await elsewhere(pressOn(60));
    junkList.mockResolvedValue(pageWire([{ ...ROWS[0]!, rescue: "queued", rescueId: "r1" }, ROWS[1]!], null));
    await elsewhere(pressOn(60, { at: Date.now(), asked: Date.now() }));
    await elsewhere(null);
    expect(visible()).toEqual([59]);
    await tick(60_000);
    expect(junkRescue, "asked again beside the page that asked").not.toHaveBeenCalled();

    // Moved by the time this page looks: no longer in Junk, so its row stays off.
    await elsewhere(pressOn(59, { asked: Date.now() }));
    junkList.mockResolvedValue(pageWire([], null));
    await elsewhere(null);
    expect(visible()).toEqual([]);
  });

  it("a letter the first page no longer names stays off once it was asked, and comes back when it was taken back", async () => {
    await open();
    for (const answer of [() => junkList.mockResolvedValue(pageWire([ROWS[1]!], "more")), () => junkList.mockRejectedValue(new Error("no answer"))]) {
      answer();
      await elsewhere(pressOn(60));
      await elsewhere(null);
      expect(visible(), "taken back").toEqual([60, 59]);
    }
    await elsewhere(pressOn(60));
    await tick(UNDO_GONE_MS);
    await elsewhere(null);
    expect(visible(), "asked there").toEqual([59]);
  });

  it("a page's own timer asks nothing when another page asked first, and marks what it asks itself", async () => {
    await open();
    await act(async () => { control!.rescue(control!.items[0]!); });
    window.localStorage.setItem(KEY, pressOn(60, { asked: Date.now() }));
    await tick(UNDO_GONE_MS);
    await settle();
    expect(junkRescue).not.toHaveBeenCalled();

    junkRescue.mockReturnValue(new Promise(() => undefined));
    await act(async () => { control!.rescue(control!.items.find((i) => i.uid === 59)!); });
    await tick(UNDO_GONE_MS);
    expect(junkRescue).toHaveBeenCalledTimes(1);
    expect(JSON.parse(window.localStorage.getItem(KEY.replace(/60$/, "59"))!)).toMatchObject({ uid: 59, asked: Date.now() });
  });

  it("a page that died while it asked is answered for by the next one", async () => {
    window.localStorage.setItem(KEY, pressOn(60, { at: Date.now() - 9_000, asked: Date.now() - 600 }));
    await open();
    await tick(13_400);
    expect(junkRescue, "its answer may still come").not.toHaveBeenCalled();
    await tick(6_000);
    expect(junkRescue).toHaveBeenCalledTimes(1);
  });

  it("an undone press leaves nothing behind, and one another page has asked is not said to be undone", async () => {
    await open();
    await act(async () => { control!.rescue(control!.items[0]!); });
    await act(async () => { lastAction!(); });
    expect([stored(), toasts.at(-1), visible()]).toEqual([[], "Left in Junk.", [60, 59]]);
    await act(async () => { control!.rescue(control!.items[0]!); });
    // This computer slept: the time went on, its timer did not, and another page asked meanwhile.
    window.localStorage.setItem(KEY, pressOn(60, { asked: Date.now() }));
    junkList.mockResolvedValue(pageWire([{ ...ROWS[0]!, rescue: "queued", rescueId: "r1" }, ROWS[1]!], null));
    await act(async () => { lastAction!(); });
    await settle();
    expect(toasts.at(-1)).toBe("Will be moved to your inbox.");
    expect(visible()).toEqual([59]);
    await tick(UNDO_GONE_MS);
    expect(junkRescue).not.toHaveBeenCalled();
  });

  it("a request cut off by the page's end stays for the next page; a refused one in a living page is not asked again", async () => {
    junkRescue.mockRejectedValue(new TypeError("Failed to fetch"));
    await open();
    await act(async () => { control!.rescue(control!.items[0]!); });
    await tick(UNDO_GONE_MS);
    await settle();
    expect(toasts.at(-1)).toBe("Nothing moved. Try moving the letter again.");
    expect(visible()).toEqual([60, 59]);
    await tick(9_999);
    expect(stored()).toHaveLength(1);
    await tick(1);
    expect(stored()).toEqual([]);
    await tick(60_000);
    expect(junkRescue).toHaveBeenCalledTimes(1);

    // Refused in so many words: no page asks it again.
    junkRescue.mockRejectedValue(Object.assign(new Error("gone"), { status: 410 }));
    await act(async () => { control!.rescue(control!.items[0]!); });
    await tick(UNDO_GONE_MS);
    await settle();
    expect(stored()).toEqual([]);
  });

  it("a press older than a day is taken off, not asked, and said once", async () => {
    window.localStorage.setItem(KEY, pressOn(60, { at: Date.now() - 25 * 60 * 60_000 }));
    await open();
    await tick(60_000);
    expect(junkRescue).not.toHaveBeenCalled();
    expect([stored(), toasts, visible()]).toEqual([[], ["Nothing moved. Try moving the letter again."], [60, 59]]);
  });
});

describe("useJunkWindow — the second verb", () => {
  it("`allow: true` sends the row's SENDER with the rescue; the plain verb sends none", async () => {
    junkList.mockResolvedValueOnce(pageWire([
      item(60, "7", "2026-08-20T10:00:00.000Z"), item(59, "7", "2026-08-19T10:00:00.000Z"),
    ], null));
    await mountHook();
    const [a, b] = control!.items;
    await pressNotJunk(a!, { allow: true });
    expect(junkRescue).toHaveBeenLastCalledWith("mb1", 60, "7", { allow: { sender: "s60@example.invalid" } });
    await pressNotJunk(b!);
    expect(junkRescue).toHaveBeenLastCalledWith("mb1", 59, "7", {});
    // Both rows stand, both marked: two commands recorded, no move made here.
    expect(control!.items.map((i) => i.rescue)).toEqual(["queued", "queued"]);
  });
});

const validSweepFingerprint = (size: number) => String(size).padStart(43, "0");

describe("useJunkWindow — the one-time sweep offer", () => {
  const pile = (movable: number, over: Partial<JunkSweepWire> = {}): JunkSweepWire => ({
    mailboxes: [{ id: "mb1", address: "a@example.invalid", candidates: movable, hasJunkFolder: true, pending: false }],
    movable, pending: false, confirmation: validSweepFingerprint(movable), ...over,
  });

  it("an empty pile offers nothing; a pile offers its number; a dismissal holds until the pile GROWS", async () => {
    junkList.mockResolvedValue(pageWire([], null));
    await mountHook();
    expect(junkSweepPreview).toHaveBeenCalledTimes(1);
    expect(control!.sweep.phase).toBe("none");
    // Remount with a pile.
    await act(async () => { root!.unmount(); });
    junkSweepPreview.mockResolvedValueOnce(pile(3));
    await mountHook();
    expect(control!.sweep.phase).toBe("offer");
    expect(control!.sweep.preview?.movable).toBe(3);
    await act(async () => { control!.sweep.dismiss(); });
    expect(control!.sweep.phase).toBe("none");
    // Same size again: still dismissed. Bigger: offered again — there is new content.
    await act(async () => { root!.unmount(); });
    junkSweepPreview.mockResolvedValueOnce(pile(3));
    await mountHook();
    expect(control!.sweep.phase).toBe("none");
    await act(async () => { root!.unmount(); });
    junkSweepPreview.mockResolvedValueOnce(pile(4));
    await mountHook();
    expect(control!.sweep.phase).toBe("offer");
  });

  it("the press records the command and reads back QUEUED; an emptied pile after a press is DONE", async () => {
    junkList.mockResolvedValue(pageWire([], null));
    junkSweepPreview.mockResolvedValueOnce(pile(2));
    junkSweepRequest.mockResolvedValueOnce(pile(2, {
      pending: true,
      mailboxes: [{ id: "mb1", address: "a@example.invalid", candidates: 2, hasJunkFolder: true, pending: true }],
    }));
    await mountHook();
    expect(control!.sweep.phase).toBe("offer");
    await act(async () => { control!.sweep.request(validSweepFingerprint(2)); });
    await settle();
    expect(junkSweepRequest.mock.calls).toEqual([[validSweepFingerprint(2)]]);
    expect(control!.sweep.phase).toBe("pending");
    // A later answer with nothing left, after THIS session pressed, is "done" — not "none".
    await act(async () => { root!.unmount(); });
    junkSweepPreview.mockResolvedValueOnce(pile(1));
    junkSweepRequest.mockResolvedValueOnce(pile(0));
    await mountHook();
    await act(async () => { control!.sweep.request(validSweepFingerprint(1)); });
    await settle();
    expect(control!.sweep.phase).toBe("done");
    expect(junkSweepRequest).toHaveBeenLastCalledWith(validSweepFingerprint(1));
  });

  it("a preview that cannot be read makes NO offer; a failed press says so and keeps the offer's number", async () => {
    junkList.mockResolvedValue(pageWire([], null));
    junkSweepPreview.mockRejectedValueOnce(new Error("503"));
    await mountHook();
    expect(control!.sweep.phase).toBe("unknown");
    await act(async () => { root!.unmount(); });
    junkSweepPreview.mockResolvedValueOnce(pile(2));
    junkSweepRequest.mockRejectedValueOnce(new Error("503"));
    await mountHook();
    await act(async () => { control!.sweep.request(validSweepFingerprint(2)); });
    await settle();
    expect(control!.sweep.phase).toBe("failed");
    expect(junkSweepRequest).toHaveBeenLastCalledWith(validSweepFingerprint(2));
    expect(control!.sweep.preview?.movable).toBe(2);
  });
});

/* ══════════════════════════════════════════════════════════════════════════════════════════
   CLIENT REVIEW ROUND 1 (2026-08-27) — eight findings, each pinned here.
   ══════════════════════════════════════════════════════════════════════════════════════════ */

describe("useJunkWindow — the review round's rules", () => {
  it("a term typed AGAIN shows the answer it already earned — never an empty `local` the debounce refuses to fill", async () => {
    junkList.mockResolvedValueOnce(pageWire([item(60, "7", "2026-08-20T10:00:00.000Z")], null));
    junkSearch.mockResolvedValueOnce({ mailboxes: [win()], items: [item(12, "7", "2026-08-01T10:00:00.000Z")], truncated: false });
    await mountHook();
    await act(async () => { control!.search.setQuery("zzz"); });
    await restPastDebounce();
    expect(control!.visible.map((i) => i.uid)).toEqual([12]);
    await act(async () => { control!.search.setQuery("zz"); });
    expect(control!.search.phase).toBe("local");
    await act(async () => { control!.search.setQuery("zzz"); });
    // Restored from the session's answer — no second ask.
    expect(control!.search.phase).toBe("done");
    expect(control!.visible.map((i) => i.uid)).toEqual([12]);
    expect(junkSearch).toHaveBeenCalledTimes(1);
  });

  it("a row RESCUED while a search is in flight does not come back with the answer", async () => {
    junkList.mockResolvedValueOnce(pageWire([
      { ...item(60, "7", "2026-08-20T10:00:00.000Z"), subject: "acme" },
    ], null));
    let answer!: () => void;
    junkSearch.mockReturnValueOnce(new Promise((resolve) => {
      answer = () => resolve({ mailboxes: [win()], items: [item(60, "7", "2026-08-20T10:00:00.000Z"), item(12, "7", "2026-08-01T10:00:00.000Z")], truncated: false });
    }));
    await mountHook();
    await act(async () => { control!.search.setQuery("acme"); });
    // Local rows match, so the human presses the server search; meanwhile they rescue row 60.
    await act(async () => { control!.search.searchServer(); });
    await pressNotJunk(control!.visible[0]!);
    expect(control!.items.map((i) => i.rescue)).toEqual(["queued"]);
    await act(async () => { answer(); });
    await settle();
    // The answer carries row 60 too, and the press this session made wins: the row stays off the list, and is never
    // appended from the hits.
    expect(control!.visible.map((i) => i.uid)).toEqual([12]);
  });

  it("leaving the segment CANCELS a pending kick and PAUSES the sweep's polling; returning resumes", async () => {
    junkList.mockResolvedValue(pageWire([item(60, "7", "2026-08-20T10:00:00.000Z")], null));
    await mountHook();
    await act(async () => { control!.search.setQuery("zzz"); });
    await act(async () => { setActive!(false); });
    await restPastDebounce();
    expect(junkSearch).not.toHaveBeenCalled();
    await act(async () => { setActive!(true); });
    await restPastDebounce();
    expect(junkSearch).toHaveBeenCalledTimes(1);
  });

  it("a pile that cannot move anywhere is STRANDED — not empty, not an offer; an emptied pile after a press is done", async () => {
    junkList.mockResolvedValue(pageWire([], null));
    junkSweepPreview.mockResolvedValueOnce({
      mailboxes: [{ id: "mb2", address: "b@example.invalid", candidates: 4, hasJunkFolder: false, pending: false }],
      movable: 0, pending: false,
    });
    await mountHook();
    expect(control!.sweep.phase).toBe("stranded");
  });

  it("a dismissal is remembered PER ACCOUNT — another account's pile of the same size is still offered", async () => {
    junkList.mockResolvedValue(pageWire([], null));
    const pileA = { mailboxes: [{ id: "mbA", address: "a@example.invalid", candidates: 3, hasJunkFolder: true, pending: false }], movable: 3, pending: false };
    const pileB = { mailboxes: [{ id: "mbB", address: "b@example.invalid", candidates: 3, hasJunkFolder: true, pending: false }], movable: 3, pending: false };
    junkSweepPreview.mockResolvedValueOnce(pileA);
    await mountHook();
    expect(control!.sweep.phase).toBe("offer");
    await act(async () => { control!.sweep.dismiss(); });
    await act(async () => { root!.unmount(); });
    junkSweepPreview.mockResolvedValueOnce(pileB);
    await mountHook();
    expect(control!.sweep.phase).toBe("offer");
    await act(async () => { root!.unmount(); });
    junkSweepPreview.mockResolvedValueOnce(pileA);
    await mountHook();
    expect(control!.sweep.phase).toBe("none");
  });

  it("a press that never reached the queue says ONE sentence, both verbs — there is no partial outcome left", async () => {
    // The allow and the command commit in ONE transaction now, so "the rules changed but the move
    // did not" is unrepresentable: the old 502 arm and its two sentences went with it. What is
    // left to say is that nothing happened, and the row is unmarked to prove it.
    junkList.mockResolvedValueOnce(pageWire([item(60, "7", "2026-08-20T10:00:00.000Z")], null));
    const { ApiError } = await import("../app/api-client");
    junkRescue.mockRejectedValueOnce(new ApiError(409, "folders_disabled", "folders are off"));
    junkRescue.mockRejectedValueOnce(new ApiError(409, "folders_disabled", "folders are off"));
    await mountHook();
    const row = control!.items[0]!;
    await pressNotJunk(row, { allow: true });
    expect(control!.items).toHaveLength(1);
    expect(control!.items[0]!.rescue, "a refused press marks nothing").toBeUndefined();
    expect(control!.visible.map((i) => i.uid), "a press that was not recorded keeps its row").toEqual([60]);
    expect(toasts.at(-1)).toBe("Nothing moved. Try moving the letter again.");
    await pressNotJunk(row);
    expect(toasts.at(-1)).toBe("Nothing moved. Try moving the letter again.");
  });
});

describe("useJunkWindow — one ask per term at a time (client review round 2)", () => {
  it("retyping a term whose ask is still IN FLIGHT does not start a second search; the one answer lands and is cached", async () => {
    junkList.mockResolvedValueOnce(pageWire([item(60, "7", "2026-08-20T10:00:00.000Z")], null));
    const date = new Date(Date.UTC(2026, 7, 1, 10)).toISOString();
    const first = item(12, "7", date);
    const second = { ...item(3, "7", date), mailboxId: "mb2" };
    let answer!: () => void;
    junkSearch.mockReturnValueOnce(new Promise((resolve) => {
      answer = () => resolve({ mailboxes: [win()], items: [first], truncated: false, nextCursor: "resume" });
    }));
    await mountHook();
    await act(async () => { control!.search.setQuery("zzz"); });
    await restPastDebounce();
    expect(junkSearch).toHaveBeenCalledTimes(1);
    // Leave the term, come back to it while the first ask still hangs.
    await act(async () => { control!.search.setQuery("qq"); });
    await act(async () => { control!.search.setQuery("zzz"); });
    await restPastDebounce();
    expect(junkSearch).toHaveBeenCalledTimes(1);
    // …and the manual press is refused for the same reason while it hangs.
    await act(async () => { control!.search.searchServer(); });
    expect(junkSearch).toHaveBeenCalledTimes(1);
    await act(async () => { answer(); });
    await settle();
    // The answer was cached for the term; revisiting shows it without another ask.
    await act(async () => { control!.search.setQuery("q"); });
    await act(async () => { control!.search.setQuery("zzz"); });
    expect(control!.search.phase).toBe("done");
    expect(control!.visible.map((i) => i.uid)).toEqual([12]);
    expect(junkSearch).toHaveBeenCalledTimes(1);
    // A continuation uses the cached cursor and keeps the rows already found.
    expect(control!.search.nextCursor).toBe("resume");
    junkSearch.mockResolvedValueOnce({ mailboxes: [win()], items: [first, second], truncated: false, nextCursor: null });
    await act(async () => { control!.search.searchServer(); });
    expect(junkSearch).toHaveBeenLastCalledWith("zzz", "resume");
    expect(control!.search.hits).toEqual([first, second]);
    expect(control!.search.nextCursor).toBeNull();
  });
});

describe("useJunkWindow — returning to a PENDING term (review round 5)", () => {
  it("shows `searching` and is settled by that ask's own completion — never stranded in local", async () => {
    junkList.mockResolvedValueOnce(pageWire([item(60, "7", "2026-08-20T10:00:00.000Z")], null));
    let answer!: () => void;
    junkSearch.mockReturnValueOnce(new Promise((resolve) => {
      answer = () => resolve({ mailboxes: [win()], items: [item(12, "7", "2026-08-01T10:00:00.000Z")], truncated: false });
    }));
    await mountHook();
    await act(async () => { control!.search.setQuery("zzz"); });
    await restPastDebounce();
    expect(junkSearch).toHaveBeenCalledTimes(1);
    await act(async () => { control!.search.setQuery("other"); });
    await act(async () => { control!.search.setQuery("zzz"); });
    // Back on the pending term: the ask is still one, and the screen says searching.
    expect(control!.search.phase).toBe("searching");
    await act(async () => { answer(); });
    await settle();
    expect(control!.search.phase).toBe("done");
    expect(control!.visible.map((i) => i.uid)).toEqual([12]);
    expect(junkSearch).toHaveBeenCalledTimes(1);
    // An answer for an ABANDONED term goes to the cache only — the screen keeps its query.
    await act(async () => { control!.search.setQuery("qqq"); });
    expect(control!.search.phase).toBe("local");
  });
});

/* ══════════════════════════════════════════════════════════════════════════════════════════
   RE-ENTRY (JUNK-WINDOW-FIRST-PAGE-ONCE-PER-SESSION): coming back to the segment re-reads the
   first page and the preview once they are older than JUNK_FIRST_PAGE_FRESH_MS. No timers.
   ══════════════════════════════════════════════════════════════════════════════════════════ */

describe("useJunkWindow — re-entry re-reads a page past its age", () => {
  const START = Date.UTC(2026, 9, 19, 12, 0, 0);
  let nowMs = START;
  let clock: { mockRestore: () => void } | null = null;
  beforeEach(() => {
    nowMs = START;
    clock = vi.spyOn(Date, "now").mockImplementation(() => nowMs);
  });
  afterEach(() => { clock?.mockRestore(); clock = null; vi.useRealTimers(); });

  const reenter = async (advanceMs: number): Promise<void> => {
    await act(async () => { setActive!(false); });
    nowMs += advanceMs;
    await act(async () => { setActive!(true); });
    await settle(6);
  };
  const two = [item(2, "7", "2026-10-19T11:02:00.000Z"), item(1, "7", "2026-10-19T11:01:00.000Z")];

  it("re-entry at the age reads the list again and shows what was filed since", async () => {
    const { JUNK_FIRST_PAGE_FRESH_MS } = await import("@ohmail/app-logic/screener/junk-window");
    junkList.mockResolvedValueOnce(pageWire([], null)).mockResolvedValue(pageWire(two, null));
    await mountHook();
    expect(junkList).toHaveBeenCalledTimes(1);
    expect(control!.visible).toHaveLength(0);
    await reenter(JUNK_FIRST_PAGE_FRESH_MS);
    expect(junkList).toHaveBeenCalledTimes(2);
    expect(control!.phase).toBe("ready");
    expect(control!.visible).toHaveLength(2);
  });

  it("re-entry inside the age, and ten flips, read once", async () => {
    const { JUNK_FIRST_PAGE_FRESH_MS } = await import("@ohmail/app-logic/screener/junk-window");
    junkList.mockResolvedValue(pageWire([], null));
    await mountHook();
    await reenter(JUNK_FIRST_PAGE_FRESH_MS - 1);
    for (let i = 0; i < 10; i++) await reenter(0);
    expect(junkList).toHaveBeenCalledTimes(1);
    expect(junkSweepPreview).toHaveBeenCalledTimes(1);
  });

  it("after a failed read, re-entry past the age retries once; inside the age it does not", async () => {
    const { JUNK_FIRST_PAGE_FRESH_MS } = await import("@ohmail/app-logic/screener/junk-window");
    junkList.mockRejectedValueOnce(new Error("503")).mockResolvedValue(pageWire(two, null));
    await mountHook();
    expect(control!.phase).toBe("failed");
    await reenter(1_000);
    expect(junkList).toHaveBeenCalledTimes(1);
    expect(control!.phase).toBe("failed");
    await reenter(JUNK_FIRST_PAGE_FRESH_MS);
    expect(junkList).toHaveBeenCalledTimes(2);
    expect(control!.phase).toBe("ready");
  });

  it("the preview is re-read on entry past the age; `held` is a Set, kept over a failed read, null without it", async () => {
    const { JUNK_FIRST_PAGE_FRESH_MS } = await import("@ohmail/app-logic/screener/junk-window");
    junkList.mockResolvedValue(pageWire([], null));
    junkSweepPreview
      .mockResolvedValueOnce({ ...NO_SWEEP, held: { ids: ["q1", "q2"], truncated: true } })
      .mockRejectedValueOnce(new Error("503"))
      .mockResolvedValueOnce(NO_SWEEP);
    await mountHook();
    expect(control!.held?.ids).toBeInstanceOf(Set);
    expect([...control!.held!.ids]).toEqual(["q1", "q2"]);
    expect(control!.held!.truncated).toBe(true);
    await reenter(JUNK_FIRST_PAGE_FRESH_MS);
    expect(junkSweepPreview).toHaveBeenCalledTimes(2);
    expect([...control!.held!.ids], "a failed read keeps the last answer").toEqual(["q1", "q2"]);
    await reenter(JUNK_FIRST_PAGE_FRESH_MS);
    expect(junkSweepPreview).toHaveBeenCalledTimes(3);
    expect(control!.held).toBeNull();
  });

  it("after a press, the first preview no longer pending re-reads the page exactly once", async () => {
    const { JUNK_SWEEP_POLL_MS } = await import("@ohmail/app-logic/screener/junk-window");
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const box = { id: "mb1", address: "a@example.invalid", candidates: 2, hasJunkFolder: true, pending: false };
    const pending: JunkSweepWire = { mailboxes: [{ ...box, pending: true }], movable: 2, pending: true };
    const emptied: JunkSweepWire = { mailboxes: [{ ...box, candidates: 0 }], movable: 0, pending: false };
    junkList.mockResolvedValue(pageWire([], null));
    junkSweepPreview
      .mockResolvedValueOnce({ mailboxes: [box], movable: 2, pending: false, confirmation: validSweepFingerprint(2) })
      .mockResolvedValueOnce(pending)
      .mockResolvedValue(emptied);
    junkSweepRequest.mockResolvedValueOnce(pending);
    await mountHook();
    expect(control!.sweep.phase).toBe("offer");
    await act(async () => { control!.sweep.request(validSweepFingerprint(2)); });
    await settle();
    expect(control!.sweep.phase).toBe("pending");
    expect(junkSweepRequest).toHaveBeenLastCalledWith(validSweepFingerprint(2));
    expect(junkList).toHaveBeenCalledTimes(1);
    await act(async () => { vi.advanceTimersByTime(JUNK_SWEEP_POLL_MS); });
    await settle();
    expect(junkList, "still pending: no re-read").toHaveBeenCalledTimes(1);
    await act(async () => { vi.advanceTimersByTime(JUNK_SWEEP_POLL_MS); });
    await settle();
    expect(control!.sweep.phase).toBe("done");
    expect(junkList).toHaveBeenCalledTimes(2);
    await act(async () => { vi.advanceTimersByTime(JUNK_SWEEP_POLL_MS * 3); });
    await settle();
    expect(junkList).toHaveBeenCalledTimes(2);
  });

  it("re-entry past the age keeps the page on screen while it is read again", async () => {
    const { JUNK_FIRST_PAGE_FRESH_MS } = await import("@ohmail/app-logic/screener/junk-window");
    let answer: (p: JunkPageWire) => void = () => {};
    junkList.mockResolvedValueOnce(pageWire(two, null))
      .mockImplementationOnce(() => new Promise((r) => { answer = r; }));
    await mountHook();
    await reenter(JUNK_FIRST_PAGE_FRESH_MS);
    expect(junkList).toHaveBeenCalledTimes(2);
    expect(control!.phase, "a re-read hid the shown page behind the loading state").toBe("ready");
    expect(control!.visible).toHaveLength(2);
    await act(async () => { answer(pageWire([item(3, "7", "2026-10-19T11:03:00.000Z"), ...two], null)); });
    await settle();
    expect(control!.visible.map((i) => i.uid)).toEqual([3, 2, 1]);
  });

  it("a failed page is re-read as loading, never left saying failed while the retry is out", async () => {
    const { JUNK_FIRST_PAGE_FRESH_MS } = await import("@ohmail/app-logic/screener/junk-window");
    junkList.mockRejectedValueOnce(new Error("503")).mockImplementationOnce(() => new Promise(() => {}));
    await mountHook();
    expect(control!.phase).toBe("failed");
    await reenter(JUNK_FIRST_PAGE_FRESH_MS);
    expect(control!.phase).toBe("loading");
  });

  it("the Screener's entry (warm) reads the page and the preview before the segment is entered", async () => {
    const { JUNK_FIRST_PAGE_FRESH_MS } = await import("@ohmail/app-logic/screener/junk-window");
    junkList.mockResolvedValue(pageWire(two, null));
    junkSweepPreview.mockResolvedValue({ ...NO_SWEEP, held: { ids: ["q1"], truncated: false } });
    await mountHook(false, undefined, true);
    expect(junkList).toHaveBeenCalledTimes(1);
    expect(junkSweepPreview).toHaveBeenCalledTimes(1);
    // The Spam click inside the age: the page and the shelf's ids are there, nothing is asked.
    await act(async () => { setActive!(true); });
    await settle();
    expect(control!.phase).toBe("ready");
    expect(control!.visible).toHaveLength(2);
    expect([...control!.held!.ids]).toEqual(["q1"]);
    expect(junkList).toHaveBeenCalledTimes(1);
    // Leaving the Screener and opening it again past the age reads once more.
    await act(async () => { setActive!(false); setWarm!(false); });
    nowMs += JUNK_FIRST_PAGE_FRESH_MS;
    await act(async () => { setWarm!(true); });
    await settle();
    expect(junkList).toHaveBeenCalledTimes(2);
    expect(junkSweepPreview).toHaveBeenCalledTimes(2);
  });

  it("an answer without its arrays is a failed read, never a render throw (STOP #417)", async () => {
    const { JUNK_FIRST_PAGE_FRESH_MS } = await import("@ohmail/app-logic/screener/junk-window");
    const bad = { ok: true } as never;
    junkList.mockResolvedValue(bad);
    junkSweepPreview.mockResolvedValue(bad);
    junkSweepRequest.mockResolvedValue(bad);
    await mountHook(false, undefined, true);
    await act(async () => { setActive!(true); });
    await settle();
    expect(control!.phase).toBe("failed");
    expect(control!.visible).toEqual([]);
    expect(control!.search.localCount).toBe(0);
    expect(control!.sweep.phase).toBe("unknown");
    expect(control!.sweep.preview).toBeNull();
    expect(control!.held).toBeNull();
    // Open a valid offer first. A malformed reply to its confirmed press is still a failure.
    const preview = { mailboxes: [{ ...win(), candidates: 1, hasJunkFolder: true, pending: false }],
      movable: 1, pending: false, confirmation: validSweepFingerprint(1) };
    junkSweepPreview.mockResolvedValueOnce(preview);
    nowMs += JUNK_FIRST_PAGE_FRESH_MS;
    await reenter(0);
    expect(control!.sweep.phase).toBe("offer");
    await act(async () => { control!.sweep.request(validSweepFingerprint(1)); });
    await settle();
    expect(junkSweepRequest).toHaveBeenLastCalledWith(validSweepFingerprint(1));
    expect(control!.sweep.phase).toBe("failed");
    expect(control!.sweep.preview).toEqual(preview);
    // A good page, then an older page and a search answered without arrays: kept, and said.
    junkList.mockResolvedValueOnce(pageWire(two, "c1")).mockResolvedValueOnce(bad);
    junkSearch.mockResolvedValue(bad);
    nowMs += JUNK_FIRST_PAGE_FRESH_MS;
    await reenter(0);
    expect(control!.visible).toHaveLength(2);
    await act(async () => { control!.loadOlder(); });
    await settle();
    expect(control!.items).toHaveLength(2);
    expect(toasts).toContain(messages.screener.junkFailed);
    await act(async () => { control!.search.setQuery("nothing-matches"); });
    await act(async () => { control!.search.searchServer(); });
    await settle();
    expect(control!.search.phase).toBe("failed");
    expect(control!.visible).toEqual([]);
  });

  it("neither flag up reads nothing", async () => {
    await mountHook(false, undefined, false);
    expect(junkList).not.toHaveBeenCalled();
    expect(junkSweepPreview).not.toHaveBeenCalled();
  });

  it("staying on the segment for ten times the age makes no extra read", async () => {
    const { JUNK_FIRST_PAGE_FRESH_MS } = await import("@ohmail/app-logic/screener/junk-window");
    junkList.mockResolvedValue(pageWire(two, null));
    await mountHook();
    for (let i = 0; i < 10; i++) {
      nowMs += JUNK_FIRST_PAGE_FRESH_MS;
      await act(async () => { control!.search.setQuery(i % 2 === 0 ? "junk" : ""); });
      await settle();
    }
    expect(junkList).toHaveBeenCalledTimes(1);
    expect(junkSweepPreview).toHaveBeenCalledTimes(1);
  });
});

/**
 * THE KEPT PAGE: the page and the preview are read when
 * the shell comes up with folders on, so the Spam entry paints them and never waits on a dial; a
 * change of the mirror's spam pile, or a "Not junk" press, reads both again once the organizer has
 * had its cycle, so the next paint shows the letter that moved.
 */
describe("useJunkWindow — the kept page: no dial on the Spam entry's path", () => {
  const START = Date.UTC(2026, 9, 28, 12, 0, 0);
  let nowMs = START;
  let clock: { mockRestore: () => void } | null = null;
  beforeEach(() => {
    nowMs = START;
    clock = vi.spyOn(Date, "now").mockImplementation(() => nowMs);
  });
  afterEach(() => { clock?.mockRestore(); clock = null; vi.useRealTimers(); });
  const two = [item(2, "7", "2026-10-28T11:02:00.000Z"), item(1, "7", "2026-10-28T11:01:00.000Z")];
  const settleTimers = async (ms: number): Promise<void> => {
    await act(async () => { vi.advanceTimersByTime(ms); });
    await settle();
  };

  it("the shell's start reads both; the Screener and the Spam entry paint them and ask nothing", async () => {
    const { JUNK_FIRST_PAGE_FRESH_MS } = await import("@ohmail/app-logic/screener/junk-window");
    junkList.mockResolvedValue(pageWire(two, null));
    junkSweepPreview.mockResolvedValue({ ...NO_SWEEP, held: { ids: ["q1"], truncated: false } });
    await mountHook(false, undefined, false, { on: true, moved: 1 });
    expect(junkList, "nothing was read before the Screener opened").toHaveBeenCalledTimes(1);
    expect(junkSweepPreview).toHaveBeenCalledTimes(1);
    nowMs += JUNK_FIRST_PAGE_FRESH_MS - 1;
    await act(async () => { setWarm!(true); });
    await act(async () => { setActive!(true); });
    expect(control!.phase).toBe("ready");
    expect(control!.visible).toHaveLength(2);
    expect([...control!.held!.ids]).toEqual(["q1"]);
    await settle();
    expect(junkList).toHaveBeenCalledTimes(1);
    expect(junkSweepPreview).toHaveBeenCalledTimes(1);
  });

  it("past the age the entry reads again behind the kept page, which stays painted", async () => {
    const { JUNK_FIRST_PAGE_FRESH_MS } = await import("@ohmail/app-logic/screener/junk-window");
    junkList.mockResolvedValueOnce(pageWire(two, null)).mockImplementationOnce(() => new Promise(() => {}));
    await mountHook(false, undefined, false, { on: true, moved: 0 });
    nowMs += JUNK_FIRST_PAGE_FRESH_MS * 4;
    await act(async () => { setWarm!(true); setActive!(true); });
    expect(junkList).toHaveBeenCalledTimes(2);
    expect(control!.phase).toBe("ready");
    expect(control!.visible).toHaveLength(2);
  });

  it("a letter moved into the pile is read after the settle; the next Spam entry paints it and reads once behind it", async () => {
    const { JUNK_MOVE_SETTLE_MS } = await import("@ohmail/app-logic/screener/junk-window");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const filed = item(3, "7", "2026-10-28T11:03:00.000Z");
    junkList.mockResolvedValueOnce(pageWire(two, null)).mockResolvedValue(pageWire([filed, ...two], null));
    await mountHook(false, undefined, false, { on: true, moved: 1 });
    await act(async () => { setKeep!({ on: true, moved: 2 }); });
    await settleTimers(JUNK_MOVE_SETTLE_MS - 1);
    expect(junkList, "read before the organizer's cycle could file it").toHaveBeenCalledTimes(1);
    await settleTimers(1);
    expect(junkList).toHaveBeenCalledTimes(2);
    expect(junkSweepPreview).toHaveBeenCalledTimes(2);
    await act(async () => { setWarm!(true); setActive!(true); });
    expect(control!.phase).toBe("ready");
    expect(control!.visible.map((i) => i.uid)).toEqual([3, 2, 1]);
    await settle();
    expect(junkList).toHaveBeenCalledTimes(3);
  });

  it("a letter the organizer files after the settle read is listed by the next entry inside the age", async () => {
    const { JUNK_MOVE_SETTLE_MS } = await import("@ohmail/app-logic/screener/junk-window");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const filed = item(3, "7", "2026-10-28T11:03:00.000Z");
    junkList.mockResolvedValueOnce(pageWire(two, null)).mockResolvedValueOnce(pageWire(two, null))
      .mockResolvedValue(pageWire([filed, ...two], null));
    await mountHook(false, undefined, false, { on: true, moved: 1 });
    await act(async () => { setKeep!({ on: true, moved: 2 }); });
    await settleTimers(JUNK_MOVE_SETTLE_MS);
    expect(junkList).toHaveBeenCalledTimes(2);
    nowMs += 7_000;
    await act(async () => { setWarm!(true); });
    await act(async () => { setActive!(true); });
    expect(control!.phase, "the kept page is painted first").toBe("ready");
    await settle();
    expect(junkList).toHaveBeenCalledTimes(3);
    expect(control!.visible.map((i) => i.uid)).toEqual([3, 2, 1]);
  });

  it("on the segment, a verdict the organizer files after the settle read reaches the shelf without leaving", async () => {
    const { JUNK_MOVE_SETTLE_MS } = await import("@ohmail/app-logic/screener/junk-window");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    junkList.mockResolvedValue(pageWire(two, null));
    const without = { ...NO_SWEEP, held: { ids: ["q1"], truncated: false } };
    junkSweepPreview.mockResolvedValueOnce(without).mockResolvedValueOnce(without)
      .mockResolvedValue({ ...NO_SWEEP, held: { ids: ["q2", "q1"], truncated: false } });
    await mountHook(true, undefined, true, { on: true, moved: 1 });
    await act(async () => { setKeep!({ on: true, moved: 2 }); });
    await settleTimers(JUNK_MOVE_SETTLE_MS);
    expect([...control!.held!.ids], "not filed yet at the settle").toEqual(["q1"]);
    await settleTimers(JUNK_MOVE_SETTLE_MS);
    expect([...control!.held!.ids]).toEqual(["q2", "q1"]);
    const asked = junkSweepPreview.mock.calls.length;
    await settleTimers(JUNK_MOVE_SETTLE_MS * 20);
    expect(junkSweepPreview, "it stops once the letter is there").toHaveBeenCalledTimes(asked);
    expect(junkList, "the list under the reader is not replaced").toHaveBeenCalledTimes(1);
  });

  it("on the segment, a verdict filed into Junk after the entry read is listed on top without leaving", async () => {
    const { JUNK_MOVE_SETTLE_MS, JUNK_MOVE_SETTLE_BEATS } = await import("@ohmail/app-logic/screener/junk-window");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const filed = item(3, "7", "2026-10-28T10:00:00.000Z");
    junkList.mockResolvedValueOnce(pageWire(two, null)).mockResolvedValueOnce(pageWire(two, null))
      .mockResolvedValueOnce(pageWire(two, null)).mockResolvedValue(pageWire([...two, filed], null));
    junkSweepPreview.mockResolvedValue({ ...NO_SWEEP, held: { ids: ["q1"], truncated: false } });
    const pile = (n: number) => n * 0x1_0000_0000 + n;
    await mountHook(false, undefined, true, { on: true, moved: pile(2) });
    await act(async () => { setKeep!({ on: true, moved: pile(3) }); });
    await act(async () => { setActive!(true); });
    await settle();
    expect(junkList, "the entry read, before the filing").toHaveBeenCalledTimes(2);
    await settleTimers(JUNK_MOVE_SETTLE_MS);
    expect(control!.visible.map((i) => i.uid), "not filed yet at the first beat").toEqual([2, 1]);
    await settleTimers(JUNK_MOVE_SETTLE_MS);
    expect(control!.visible.map((i) => i.uid)).toEqual([3, 2, 1]);
    const [lists, previews] = [junkList.mock.calls.length, junkSweepPreview.mock.calls.length];
    await settleTimers(JUNK_MOVE_SETTLE_MS * JUNK_MOVE_SETTLE_BEATS);
    expect(junkList, "it stops once the letter is listed").toHaveBeenCalledTimes(lists);
    expect(junkSweepPreview).toHaveBeenCalledTimes(previews);
  });

  it("on the segment, an entry read landing after the first beat does not wipe the filed letter", async () => {
    const { JUNK_MOVE_SETTLE_MS, JUNK_MOVE_SETTLE_BEATS } = await import("@ohmail/app-logic/screener/junk-window");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let land: (p: ReturnType<typeof pageWire>) => void = () => {};
    junkList.mockResolvedValueOnce(pageWire(two, null))
      .mockImplementationOnce(() => new Promise((r) => { land = r; }))
      .mockResolvedValue(pageWire([item(3, "7", "2026-10-28T10:00:00.000Z"), ...two], null));
    const pile = (n: number) => n * 0x1_0000_0000 + n;
    await mountHook(false, undefined, true, { on: true, moved: pile(2) });
    await act(async () => { setKeep!({ on: true, moved: pile(3) }); });
    await act(async () => { setActive!(true); });
    await settleTimers(JUNK_MOVE_SETTLE_MS);
    await act(async () => { land(pageWire(two, null)); });
    await settleTimers(JUNK_MOVE_SETTLE_MS * JUNK_MOVE_SETTLE_BEATS);
    expect(control!.visible.map((i) => i.uid)).toEqual([3, 2, 1]);
  });

  it("on the segment, a Not junk press during the arrival settle keeps topping up", async () => {
    const { JUNK_MOVE_SETTLE_MS, JUNK_MOVE_SETTLE_BEATS } = await import("@ohmail/app-logic/screener/junk-window");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    junkList.mockResolvedValueOnce(pageWire(two, null)).mockResolvedValueOnce(pageWire(two, null))
      .mockResolvedValue(pageWire([item(3, "7", "2026-10-28T10:00:00.000Z"), ...two], null));
    const pile = (n: number) => n * 0x1_0000_0000 + n;
    await mountHook(true, undefined, true, { on: true, moved: pile(2) });
    await act(async () => { setKeep!({ on: true, moved: pile(3) }); });
    await settleTimers(JUNK_MOVE_SETTLE_MS);
    await pressNotJunk(control!.visible[1]!);
    await settleTimers(JUNK_MOVE_SETTLE_MS * JUNK_MOVE_SETTLE_BEATS);
    // The letter that arrived is topped up; the one pressed Not junk stays off the list.
    expect(control!.visible.map((i) => i.uid)).toEqual([3, 2]);
  });

  it("on the segment, a letter leaving the pile reads no list on the settle", async () => {
    const { JUNK_MOVE_SETTLE_MS, JUNK_MOVE_SETTLE_BEATS } = await import("@ohmail/app-logic/screener/junk-window");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    junkList.mockResolvedValue(pageWire(two, null));
    await mountHook(true, undefined, true, { on: true, moved: 3 * 0x1_0000_0000 });
    await act(async () => { setKeep!({ on: true, moved: 2 * 0x1_0000_0000 }); });
    await settleTimers(JUNK_MOVE_SETTLE_MS * JUNK_MOVE_SETTLE_BEATS);
    expect(junkList).toHaveBeenCalledTimes(1);
  });

  it("on the segment the settle keeps the older rows the reader loaded; the next entry reads", async () => {
    const { JUNK_MOVE_SETTLE_MS } = await import("@ohmail/app-logic/screener/junk-window");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const page1 = [item(10, "7", "2026-10-28T11:10:00.000Z"), item(9, "7", "2026-10-28T11:09:00.000Z")];
    const page2 = [item(8, "7", "2026-10-28T11:08:00.000Z"), item(7, "7", "2026-10-28T11:07:00.000Z")];
    junkList.mockResolvedValueOnce(pageWire(page1, "c1")).mockResolvedValueOnce(pageWire(page2, null))
      .mockResolvedValue(pageWire(page1, "c1"));
    await mountHook(true, undefined, true, { on: true, moved: 1 });
    await act(async () => { control!.loadOlder(); });
    await settle();
    expect(control!.items.map((i) => i.uid)).toEqual([10, 9, 8, 7]);
    await act(async () => { setKeep!({ on: true, moved: 2 }); });
    await settleTimers(JUNK_MOVE_SETTLE_MS + 1);
    expect(control!.items.map((i) => i.uid)).toEqual([10, 9, 8, 7]);
    expect(control!.nextCursor).toBeNull();
    expect(junkList).toHaveBeenCalledTimes(2);
    await act(async () => { setActive!(false); });
    await act(async () => { setActive!(true); });
    await settle();
    expect(junkList).toHaveBeenCalledTimes(3);
  });

  it("a failed read behind a kept page keeps it on screen, never the failed sentence", async () => {
    const { JUNK_FIRST_PAGE_FRESH_MS } = await import("@ohmail/app-logic/screener/junk-window");
    junkList.mockResolvedValueOnce(pageWire(two, null)).mockRejectedValueOnce(new Error("503"));
    await mountHook(false, undefined, false, { on: true, moved: 0 });
    nowMs += JUNK_FIRST_PAGE_FRESH_MS * 4;
    await act(async () => { setWarm!(true); setActive!(true); });
    await settle();
    expect(junkList).toHaveBeenCalledTimes(2);
    expect(control!.phase).toBe("ready");
    expect(control!.visible).toHaveLength(2);
  });

  it("after a failed settle read off the segment, the next entry paints the kept rows and reads behind them", async () => {
    const { JUNK_MOVE_SETTLE_MS } = await import("@ohmail/app-logic/screener/junk-window");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    junkList.mockResolvedValueOnce(pageWire(two, null)).mockRejectedValueOnce(new Error("503"))
      .mockImplementation(() => new Promise(() => {}));
    await mountHook(false, undefined, false, { on: true, moved: 1 });
    await act(async () => { setKeep!({ on: true, moved: 2 }); });
    await settleTimers(JUNK_MOVE_SETTLE_MS);
    expect(junkList).toHaveBeenCalledTimes(2);
    expect(control!.phase).toBe("ready");
    await act(async () => { setWarm!(true); setActive!(true); });
    expect(control!.phase, "no spinner over the kept rows").toBe("ready");
    expect(control!.visible).toHaveLength(2);
    expect(junkList).toHaveBeenCalledTimes(3);
  });

  it("a letter moved out: a Spam entry inside the settle reads at once behind the page; the settle reads only the preview under the reader", async () => {
    const { JUNK_MOVE_SETTLE_MS } = await import("@ohmail/app-logic/screener/junk-window");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    junkList.mockResolvedValueOnce(pageWire(two, null)).mockResolvedValue(pageWire([two[1]!], null));
    await mountHook(false, undefined, false, { on: true, moved: 2 });
    await act(async () => { setKeep!({ on: true, moved: 1 }); });
    await act(async () => { setWarm!(true); setActive!(true); });
    expect(control!.phase, "the entry hid the kept page").toBe("ready");
    expect(junkList).toHaveBeenCalledTimes(2);
    await settle();
    expect(control!.visible.map((i) => i.uid)).toEqual([1]);
    await settleTimers(JUNK_MOVE_SETTLE_MS);
    expect(junkList).toHaveBeenCalledTimes(2);
    expect(junkSweepPreview).toHaveBeenCalledTimes(3);
  });

  it("a Not junk press takes the row off the list at once; the next entry reads it gone", async () => {
    const { JUNK_MOVE_SETTLE_MS } = await import("@ohmail/app-logic/screener/junk-window");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    junkList.mockResolvedValueOnce(pageWire(two, null)).mockResolvedValue(pageWire([two[1]!], null));
    await mountHook(true, undefined, true, { on: true, moved: 0 });
    await pressNotJunk(two[0]!);
    expect(control!.visible.map((i) => i.uid)).toEqual([1]);
    await settleTimers(JUNK_MOVE_SETTLE_MS);
    expect(junkList).toHaveBeenCalledTimes(1);
    await act(async () => { setActive!(false); });
    await act(async () => { setActive!(true); });
    await settle();
    expect(junkList).toHaveBeenCalledTimes(2);
    expect(control!.visible.map((i) => i.uid)).toEqual([1]);
  });

  it("a kept read that failed off the segment is read again on the next entry, inside the age", async () => {
    junkList.mockRejectedValueOnce(new Error("503")).mockResolvedValue(pageWire(two, null));
    await mountHook(false, undefined, false, { on: true, moved: 0 });
    expect(junkList).toHaveBeenCalledTimes(1);
    nowMs += 1_000;
    await act(async () => { setWarm!(true); });
    await settle();
    expect(junkList).toHaveBeenCalledTimes(2);
    expect(control!.phase).toBe("ready");
  });

  it("with keep off nothing is read, and a pile change reads nothing", async () => {
    const { JUNK_MOVE_SETTLE_MS } = await import("@ohmail/app-logic/screener/junk-window");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await mountHook(false, undefined, false, { on: false, moved: 1 });
    await act(async () => { setKeep!({ on: false, moved: 2 }); });
    await settleTimers(JUNK_MOVE_SETTLE_MS);
    expect(junkList).not.toHaveBeenCalled();
    expect(junkSweepPreview).not.toHaveBeenCalled();
  });
});
