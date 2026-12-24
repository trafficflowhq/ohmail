/** @vitest-environment jsdom */
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextIntlClientProvider, useTranslations } from "next-intl";
import messages from "../messages/en.json";
import { TextProvider } from "@ohmail/app/text";
import { useScreenerWords } from "../../../packages/app/src/screener/words.js";
import { placeLabel } from "@ohmail/app-logic/text/format";
import type { ToastOptions } from "@ohmail/app-logic/press/report";
import type { OhmailEngine } from "@ohmail/client-engine";
import type { ScreenerState, SpamRow } from "@ohmail/app-logic/screener/screener-state";
import type { ShellDispatch } from "@ohmail/app-logic/press/shell-dispatch";
import { resetDurabilityForTest } from "@ohmail/client-engine/durable";
import {
  ISO, act, installShellEnv, teardownShellEnv, tick, liveAccountResponse,
} from "./fixtures/live-walk-shell";

/**
 * ONE PRESS OVER THE TICKED SENDERS OF A KEPT PILE RAISES ONE REPORT AND ONE UNDO.
 *
 * ## THE SHAPE THIS CARRIES
 *
 * `screener-reversal-holds.test.ts` proved each release path hands a collector its real result and
 * withholds its own sentence. This file is the press that raised those collectors: `correctKept`
 * over several ticked senders of one pile. Before it, a reader who ticked two senders and pressed
 * the panel's correction got TWO reports and TWO Undo capsules — each release raising its own offer
 * through the door. Now the whole press reserves ONE Undo before its first write, waits for every
 * sender's answer, and says ONE report; its ONE Undo cancels each still-held press by its own kind
 * and sends the remaining reversals, so a mixed selection loses no sender's work to another's
 * cancellation.
 *
 * ## THE HARNESS
 *
 * The real shell dispatch spine (`useShellDispatch`) over the engine and the mirror, wired exactly
 * as `screener/live.ts` wires it — the model's `releaseWindow` is `press.screenerRelease` (the one
 * window, with its `reserve`), and its `toast` is `press.undoToast` (the one door, so `z` presses
 * what the button presses). The Screener state is mounted beside it over the same engine, and the
 * press is driven through `state.correctKept` directly: the panel's multi-select is a later job, and
 * the state is where the group's one report is raised. The World is the `/sync` fetch mock the
 * walks use, serving rules and moves the way the service does.
 */

const QUARANTINE = "ohmail/Quarantine";

interface Msg { id: string; from: string; folder: string; date: string }
interface RuleRow { id: string; kind: "sender" | "domain"; match: string; destination: string }
interface Change { type: string; op: string; id: string; seq: number; updatedAt: string; entity: unknown }

class World {
  seq = 0;
  msgs = new Map<string, Msg>();
  rules = new Map<string, RuleRow>();
  log: Change[] = [];
  /** Every move applied, in order — the wire's account of what moved. */
  posts: string[] = [];
  /** Every rule PATCH applied, in order. */
  patches: string[] = [];
  /** Every state-changing request ATTEMPTED, in order — logged before any delay or refusal. */
  attempts: string[] = [];
  /** Every rule DELETE applied, in order, by id. */
  deletes: string[] = [];
  /** Every rule POST that minted a rule, in order. */
  creates: string[] = [];
  /** The ids the server minted for created rules, in order — the distinct server id of a creation. */
  madeIds: string[] = [];
  /** Refuse the PATCH for these rule ids — a release the wire would not take, or a stale reversal. */
  refuseRulePatchOf: string[] = [];
  /** Answer one rule's PATCH this many ms later — a release whose answer lands last. */
  delayRulePatch = new Map<string, number>();
  /** How many rules this World has minted, for the id it gives each creation. */
  madeCount = 0;
  /** Answer every move POST this many ms later — the letter that moves last. */
  moveDelayMs = 0;
  /** Hold every move POST's answer until this promise resolves. */
  moveGate: Promise<void> | null = null;
  /** Hold every rule POST's answer until this promise resolves — gated after the request was made. */
  ruleGate: Promise<void> | null = null;
  /** Answer a rule POST this way instead of minting a rule with 201. */
  ruleScript: ((match: string, destination: string) => Response) | null = null;

  private entityOf(m: Msg): unknown {
    return {
      id: m.id, accountId: "acct_live_1", mailboxId: "mb_1", threadId: null, messageIdHeader: null,
      subject: `subject of ${m.id}`,
      from: { name: `Sender ${m.id}`, address: m.from },
      to: [], cc: [], date: m.date, folder: m.folder, snippet: `snippet of ${m.id}`,
      unread: true, hasAttachments: false, attachmentCount: 0, sensitivity: {},
      triage: null, labels: [], remoteContent: "none", updatedAt: ISO,
    };
  }

  ruleEntityOf(r: RuleRow): unknown {
    return {
      id: r.id, kind: r.kind, match: r.match, destination: r.destination, priority: 0,
      provenance: "manual", enabled: true,
      subjectContains: null, bodyContains: null,
      stats: { hits: 0, lastHitAt: null, demotions: 0 }, createdAt: ISO, updatedAt: ISO,
    };
  }

  add(m: Msg): void {
    this.msgs.set(m.id, m);
    this.log.push({ type: "message", op: "create", id: m.id, seq: ++this.seq, updatedAt: ISO, entity: this.entityOf(m) });
  }

  addRule(r: RuleRow): void {
    this.rules.set(r.id, r);
    this.log.push({ type: "rule", op: "create", id: r.id, seq: ++this.seq, updatedAt: ISO, entity: this.ruleEntityOf(r) });
  }

  private move(id: string, folder: string): void {
    const m = this.msgs.get(id);
    if (!m) return;
    m.folder = folder;
    this.log.push({ type: "message", op: "move", id, seq: ++this.seq, updatedAt: ISO, entity: this.entityOf(m) });
  }

  moveOne(id: string, folder: string): Response {
    const m = this.msgs.get(id);
    if (!m) {
      return new Response(JSON.stringify({ error: { code: "not_found", message: "message not found" } }),
        { status: 404, headers: { "content-type": "application/json" } });
    }
    this.move(id, folder);
    return new Response(JSON.stringify(this.entityOf(m)),
      { status: 200, headers: { "content-type": "application/json", "X-Sync-Seq": String(this.seq) } });
  }

  createRule(id: string, kind: "sender" | "domain", match: string, destination: string): Response {
    const r: RuleRow = { id, kind, match, destination };
    this.rules.set(id, r);
    this.log.push({ type: "rule", op: "create", id, seq: ++this.seq, updatedAt: ISO, entity: this.ruleEntityOf(r) });
    return new Response(JSON.stringify(this.ruleEntityOf(r)),
      { status: 201, headers: { "content-type": "application/json", "X-Sync-Seq": String(this.seq) } });
  }

  deleteRule(id: string): Response {
    const r = this.rules.get(id);
    if (!r) {
      return new Response(JSON.stringify({ error: { code: "not_found", message: "rule not found" } }),
        { status: 404, headers: { "content-type": "application/json" } });
    }
    this.rules.delete(id);
    this.log.push({ type: "rule", op: "delete", id, seq: ++this.seq, updatedAt: ISO, entity: null });
    return new Response("{}",
      { status: 200, headers: { "content-type": "application/json", "X-Sync-Seq": String(this.seq) } });
  }

  /**
   * The rule PATCH a release (and its reversal) travel as: the release's letters move, the rule
   * lands at its new destination. Refused whole where this World is told to refuse this rule — the
   * release's own refusal, or a reversal that met a transaction the wire no longer stands behind.
   */
  async rulePatch(id: string, destination: string, release?: { messageIds: string[]; from: string; to: string }): Promise<Response> {
    this.attempts.push(`PATCH rule ${id} → ${destination}`);
    const delay = this.delayRulePatch.get(id);
    if (delay !== undefined) {
      // ONE answer late, not every answer: the reversal's own PATCH must not sleep again behind
      // the release that was delayed here.
      this.delayRulePatch.delete(id);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
    if (this.refuseRulePatchOf.includes(id)) {
      return new Response(JSON.stringify({ error: { code: "conflict", message: "stale" } }),
        { status: 409, headers: { "content-type": "application/json" } });
    }
    const r = this.rules.get(id);
    if (!r) {
      return new Response(JSON.stringify({ error: { code: "not_found", message: "rule not found" } }),
        { status: 404, headers: { "content-type": "application/json" } });
    }
    for (const messageId of release?.messageIds ?? []) {
      this.posts.push(`move ${messageId} → ${release!.to}`);
      this.move(messageId, release!.to);
    }
    r.destination = destination;
    this.patches.push(`rule ${id} → ${destination}`);
    this.log.push({ type: "rule", op: "update", id, seq: ++this.seq, updatedAt: ISO, entity: this.ruleEntityOf(r) });
    return new Response(JSON.stringify(this.ruleEntityOf(r)),
      { status: 200, headers: { "content-type": "application/json", "X-Sync-Seq": String(this.seq) } });
  }

  syncFrom(since: string): Response {
    const from = Number(String(since).replace(/^c/, "")) || 0;
    const rows = this.log.filter((c) => c.seq > from);
    return new Response(JSON.stringify({
      changes: {
        creates: rows.filter((c) => c.op === "create"),
        updates: rows.filter((c) => c.op === "update"),
        moves: rows.filter((c) => c.op === "move"),
        deletes: rows.filter((c) => c.op === "delete"),
      },
      cursor: String(this.seq), hasMore: false, serverTime: ISO,
    }), { status: 200, headers: { "content-type": "application/json" } });
  }
}

let w: World;

function installWorld(): void {
  const respond = async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (url.includes("/sync")) {
      return w.syncFrom(new URL(url, "http://x").searchParams.get("since") ?? "0");
    }
    if (url.includes("/consent")) {
      return new Response(JSON.stringify({
        seedConfirmedAt: ISO, screeningResetAt: null, dormancyDays: 60,
        counts: { decidedSenders: 0, activeUndecidedSenders: 1, dormantUndecidedSenders: 0 },
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    const mv = /\/messages\/([^/?]+)\/move$/.exec(url);
    if (mv && method === "POST") {
      const folder = (JSON.parse(String(init?.body ?? "{}")) as { folder?: string }).folder ?? "";
      w.attempts.push(`POST move ${mv[1]} → ${folder}`);
      if (w.moveGate) await w.moveGate;
      if (w.moveDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, w.moveDelayMs));
      return w.moveOne(mv[1]!, folder);
    }
    const rl = /\/rules\/([^/?]+)$/.exec(url);
    if (rl && method === "PATCH") {
      const { destination, release } = JSON.parse(String(init?.body ?? "{}")) as {
        destination: string; release?: { messageIds: string[]; from: string; to: string };
      };
      return w.rulePatch(rl[1]!, destination, release);
    }
    if (rl && method === "DELETE") {
      w.attempts.push(`DELETE rule ${rl[1]}`);
      w.deletes.push(`rule ${rl[1]}`);
      return w.deleteRule(rl[1]!);
    }
    if (method === "POST" && /\/rules$/.test(url)) {
      const { kind, match, destination } = JSON.parse(String(init?.body ?? "{}")) as {
        kind: string; match: string; destination: string;
      };
      w.attempts.push(`POST rule ${match} → ${destination}`);
      if (w.ruleGate) await w.ruleGate;
      if (w.ruleScript) return w.ruleScript(match, destination);
      const id = `rule-made-${++w.madeCount}`;
      w.creates.push(`rule ${match} → ${destination}`);
      w.madeIds.push(id);
      return w.createRule(id, kind === "domain" ? "domain" : "sender", match, destination);
    }
    return new Response("{}", { status: 200 });
  };
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
    liveAccountResponse(await respond(input, init)));
}

const probeRoots: Root[] = [];
const h = React.createElement;
const toasts: Array<ToastOptions & { message: string }> = [];

interface ProbeHandle {
  get: () => ScreenerState;
  press: () => ShellDispatch;
  settle: (ms?: number) => Promise<void>;
}

/** Mount the real dispatch spine beside the Screener state, wired as the live frame wires them. */
async function mountProbe(engine: OhmailEngine): Promise<ProbeHandle> {
  const { useShellDispatch } = await import("@ohmail/app-logic/press/shell-dispatch");
  const { useScreenerState } = await import("@ohmail/app-logic/screener/screener-state");
  let latest: { press: ShellDispatch; state: ScreenerState } | null = null;
  let force: (() => void) | null = null;
  function Probe(): null {
    const [v, setV] = React.useState(0);
    force = () => setV((x) => x + 1);
    React.useEffect(() => engine.subscribe(() => setV((x) => x + 1)), [engine]);
    const t = useTranslations();
    const reader = engine.read();
    const press = useShellDispatch({
      engine, reader, t, placeLabel, demo: false, refreshFacts: () => {}, scope: null,
      toast: (message: string, options?: ToastOptions) => { toasts.push({ message, ...options }); },
    });
    const state = useScreenerState(
      engine, null, v, press.undoToast, useScreenerWords(),
      undefined, undefined, true, undefined, undefined, undefined, undefined,
      press.screenerRelease ?? undefined,
    );
    latest = { press, state };
    return null;
  }
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  probeRoots.push(root);
  await act(async () => {
    root.render(h(
      NextIntlClientProvider,
      { locale: "en", messages, timeZone: "UTC", now: new Date(ISO),
        children: h(TextProvider, { locale: "en", messages: messages as never, timeZone: "UTC", children: h(Probe) }),
      },
    ));
  });
  return {
    get: (): ScreenerState => {
      expect(latest, "the probe never rendered").not.toBeNull();
      return latest!.state;
    },
    press: (): ShellDispatch => {
      expect(latest, "the probe never rendered").not.toBeNull();
      return latest!.press;
    },
    settle: async (ms = 400): Promise<void> => {
      await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
      await act(async () => { force?.(); });
      await act(async () => { await Promise.resolve(); });
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    },
  };
}

/** The live engine over this file's World, drained once so the mirror holds the seed. */
async function pressEngine(): Promise<OhmailEngine> {
  const { createEngine } = await import("../app/shell/engine-config");
  const engine = createEngine(false, { NEXT_PUBLIC_API_BASE: "/api" }, null);
  await engine.syncOnce();
  return engine;
}

function dropProbeRoots(): Promise<void>[] {
  return probeRoots.splice(0).map((root) => act(async () => root.unmount()));
}

const ADDR_A = "tick-a@example.invalid";
const ADDR_B = "tick-b@example.invalid";
const ADDR_C = "tick-c@example.invalid";
const ADDR_D = "tick-d@example.invalid";

/** Two spam senders, each held by their own sender rule, each with one letter in Quarantine. */
function seedTwoRuled(): void {
  w = new World();
  w.addRule({ id: "rule-a", kind: "sender", match: ADDR_A, destination: QUARANTINE });
  w.add({ id: "letter-a", from: ADDR_A, folder: QUARANTINE, date: "2026-08-03T09:00:00.000Z" });
  w.addRule({ id: "rule-b", kind: "sender", match: ADDR_B, destination: QUARANTINE });
  w.add({ id: "letter-b", from: ADDR_B, folder: QUARANTINE, date: "2026-08-02T09:00:00.000Z" });
}

describe("one press over the ticked senders of a pile", () => {
  let engine: OhmailEngine;
  let probe: ProbeHandle;

  beforeEach(async () => {
    // A lost write latches the durability notice for the whole session; every test here is a fresh
    // session, so the latch is cleared before it runs — one test's storage refusal must not make
    // the next test's decisions degrade.
    resetDurabilityForTest();
    installShellEnv();
    window.localStorage.clear();
    toasts.length = 0;
    seedTwoRuled();
    installWorld();
    engine = await pressEngine();
    probe = await mountProbe(engine);
    await probe.settle();
  });

  afterEach(async () => {
    await Promise.all(dropProbeRoots());
    window.localStorage.clear();
    await teardownShellEnv();
  });

  it("raises ONE report and ONE Undo, and the Undo restores both rule destinations and both letter folders", async () => {
    const state = probe.get();
    const rows = state.spam.filter((r) => r.sender.from.address === ADDR_A || r.sender.from.address === ADDR_B);
    expect(rows, "the two ticked senders are not both in Spam").toHaveLength(2);

    await act(async () => {
      probe.get().correctKept("spam", rows, "ohbox");
    });
    await probe.settle();

    // ONE REPORT, ONE UNDO: the whole press raises a single offer, not one per sender.
    const offers = toasts.filter((t) => t.onAction !== undefined);
    expect(offers, "the press raised more than one Undo offer").toHaveLength(1);

    // The press moved both senders' letters out and retargeted both rules.
    expect(w.patches).toEqual(["rule rule-a → INBOX", "rule rule-b → INBOX"]);
    expect(w.msgs.get("letter-a")!.folder).toBe("INBOX");
    expect(w.msgs.get("letter-b")!.folder).toBe("INBOX");

    // ONE Undo takes the whole press back: both rules and both letters.
    await act(async () => { offers[0]!.onAction!(); });
    await probe.settle();

    expect(w.rules.get("rule-a")!.destination, "the first rule did not come back").toBe(QUARANTINE);
    expect(w.rules.get("rule-b")!.destination, "the second rule did not come back").toBe(QUARANTINE);
    expect(w.msgs.get("letter-a")!.folder, "the first letter did not come back").toBe(QUARANTINE);
    expect(w.msgs.get("letter-b")!.folder, "the second letter did not come back").toBe(QUARANTINE);
  }, 30000);

  it("answers that land apart: the one report waits for the sender still in flight, and the one Undo restores both", async () => {
    // The engine's outbox answers its presses in the order they were pressed, so the shape this
    // World can give is answers landing APART: the first sender answers at once, the second is a
    // second late. The report must not be said over the half-answered press — and must be said
    // once, when the last answer lands.
    w.delayRulePatch.set("rule-b", 1000);
    const rows = probe.get().spam.filter((r) => r.sender.from.address === ADDR_A || r.sender.from.address === ADDR_B);
    expect(rows).toHaveLength(2);

    await act(async () => { probe.get().correctKept("spam", rows, "ohbox"); });
    await probe.settle(200);
    // The first sender has answered and been recorded; the second is still in flight. No report.
    expect(w.patches, "the first sender did not release").toContain("rule rule-a → INBOX");
    expect(w.patches, "the second sender answered while still in flight").not.toContain("rule rule-b → INBOX");
    expect(toasts.filter((t) => t.onAction !== undefined), "the report was said over a half-answered press").toHaveLength(0);

    await probe.settle(2000);
    const offers = toasts.filter((t) => t.onAction !== undefined);
    expect(offers, "the report was not said once every sender had answered").toHaveLength(1);

    await act(async () => { offers[0]!.onAction!(); });
    await probe.settle();
    expect(w.rules.get("rule-a")!.destination).toBe(QUARANTINE);
    expect(w.rules.get("rule-b")!.destination).toBe(QUARANTINE);
    expect(w.msgs.get("letter-a")!.folder).toBe(QUARANTINE);
    expect(w.msgs.get("letter-b")!.folder).toBe(QUARANTINE);
  }, 30000);

  it("a `z` pressed before the report is kept for it, and the one Undo fires when the last answer lands", async () => {
    w.delayRulePatch.set("rule-a", 1000);
    const rows = probe.get().spam.filter((r) => r.sender.from.address === ADDR_A || r.sender.from.address === ADDR_B);
    expect(rows).toHaveLength(2);

    await act(async () => { probe.get().correctKept("spam", rows, "ohbox"); });
    await probe.settle(200);
    // The press reserved its Undo before the first write; `z` now, before the report, is kept for it.
    let took = false;
    await act(async () => { took = probe.press().runArmedUndo(); });
    expect(took, "`z` found no act to keep for the press that was still answering").toBe(true);
    expect(toasts.filter((t) => t.onAction !== undefined), "an offer was shown before the report").toHaveLength(0);

    await probe.settle(1200);
    // The report landed onto the reserved claim and the kept `z` fired it: no button was pressed,
    // and both senders are back.
    expect(w.rules.get("rule-a")!.destination, "the kept `z` did not restore the first sender").toBe(QUARANTINE);
    expect(w.rules.get("rule-b")!.destination, "the kept `z` did not restore the second sender").toBe(QUARANTINE);
    expect(w.msgs.get("letter-a")!.folder).toBe(QUARANTINE);
    expect(w.msgs.get("letter-b")!.folder).toBe(QUARANTINE);
    expect(toasts.filter((t) => t.onAction !== undefined), "the fired Undo was shown as an offer").toHaveLength(0);
  }, 30000);

  it("a stale sender's reversal is left, and the others finish", async () => {
    const rows = probe.get().spam.filter((r) => r.sender.from.address === ADDR_A || r.sender.from.address === ADDR_B);
    expect(rows).toHaveLength(2);
    await act(async () => { probe.get().correctKept("spam", rows, "ohbox"); });
    await probe.settle();
    const offers = toasts.filter((t) => t.onAction !== undefined);
    expect(offers).toHaveLength(1);

    // The first sender's reversal now meets a transaction the wire no longer stands behind.
    w.refuseRulePatchOf = ["rule-a"];
    await act(async () => { offers[0]!.onAction!(); });
    await probe.settle();

    // The stale sender is left exactly as the release left it; the other is taken back.
    expect(w.rules.get("rule-a")!.destination, "the stale sender's rule was forced back").toBe("INBOX");
    expect(w.msgs.get("letter-a")!.folder, "the stale sender's letter was forced back").toBe("INBOX");
    expect(w.rules.get("rule-b")!.destination, "the other sender did not finish").toBe(QUARANTINE);
    expect(w.msgs.get("letter-b")!.folder, "the other sender's letter did not finish").toBe(QUARANTINE);
  }, 30000);

  it("the same Undo pressed twice restores once", async () => {
    const rows = probe.get().spam.filter((r) => r.sender.from.address === ADDR_A || r.sender.from.address === ADDR_B);
    expect(rows).toHaveLength(2);
    await act(async () => { probe.get().correctKept("spam", rows, "ohbox"); });
    await probe.settle();
    const offers = toasts.filter((t) => t.onAction !== undefined);
    expect(offers).toHaveLength(1);

    await act(async () => { offers[0]!.onAction!(); });
    await act(async () => { offers[0]!.onAction!(); });
    await probe.settle();

    // Two releases and one Undo each — the second press of the same Undo dispatched nothing again.
    expect(w.patches, "the Undo ran twice").toEqual([
      "rule rule-a → INBOX", "rule rule-b → INBOX",
      "rule rule-a → " + QUARANTINE, "rule rule-b → " + QUARANTINE,
    ]);
    expect(w.msgs.get("letter-a")!.folder).toBe(QUARANTINE);
    expect(w.msgs.get("letter-b")!.folder).toBe(QUARANTINE);
  }, 30000);

  it("a sender the wire refused adds no inverse to the Undo, and is counted, never guessed at", async () => {
    // The first sender's release is refused at the press; the second stands.
    w.refuseRulePatchOf = ["rule-a"];
    const rows = probe.get().spam.filter((r) => r.sender.from.address === ADDR_A || r.sender.from.address === ADDR_B);
    expect(rows).toHaveLength(2);
    await act(async () => { probe.get().correctKept("spam", rows, "ohbox"); });
    await probe.settle();

    // The refused sender never moved; the report counts it rather than claiming it changed.
    expect(w.rules.get("rule-a")!.destination).toBe(QUARANTINE);
    expect(w.msgs.get("letter-a")!.folder).toBe(QUARANTINE);
    const offers = toasts.filter((t) => t.onAction !== undefined);
    expect(offers, "the part-refused press raised no single Undo").toHaveLength(1);
    expect(offers[0]!.message, "the report did not count the refused sender").toContain("could not be moved");

    await act(async () => { offers[0]!.onAction!(); });
    await probe.settle();
    // The Undo restores the sender that stood, and reaches for the refused one's nothing.
    expect(w.rules.get("rule-b")!.destination, "the sender that stood was not taken back").toBe(QUARANTINE);
    expect(w.msgs.get("letter-b")!.folder).toBe(QUARANTINE);
    expect(w.patches.filter((p) => p.startsWith("rule rule-a")), "the Undo reached for the refused sender's inverse")
      .toEqual([]);
  }, 30000);

  it("I pressed something else while my three were still answering, and one was refused: I hear about the one", async () => {
    // The group of three is still answering when the person presses something else: `z` past the
    // eight seconds an unanswered press keeps `z` for itself — the door lets it go — and then a
    // newer press, one sender. The engine answers its presses in order, so the newer press's own
    // Undo lands at the refusal's moment; when the third sender's refusal arrives the group's one
    // report finds the door taken: it owes no Undo and no sentence for what stood, but the refusal
    // is the one part no other voice carries.
    w.addRule({ id: "rule-c", kind: "sender", match: ADDR_C, destination: QUARANTINE });
    w.add({ id: "letter-c", from: ADDR_C, folder: QUARANTINE, date: "2026-08-01T09:00:00.000Z" });
    w.addRule({ id: "rule-d", kind: "sender", match: ADDR_D, destination: QUARANTINE });
    w.add({ id: "letter-d", from: ADDR_D, folder: QUARANTINE, date: "2026-07-31T09:00:00.000Z" });
    await engine.syncOnce();
    await probe.settle();

    // The third sender's refusal lands last; the first two answer at once.
    w.delayRulePatch.set("rule-c", 9000);
    w.refuseRulePatchOf = ["rule-c"];
    const rows = probe.get().spam.filter(
      (r) =>
        r.sender.from.address === ADDR_A || r.sender.from.address === ADDR_B || r.sender.from.address === ADDR_C,
    );
    expect(rows, "the three ticked senders are not all in Spam").toHaveLength(3);

    await act(async () => { probe.get().correctKept("spam", rows, "ohbox"); });
    await probe.settle(200);
    expect(w.patches, "the fast senders did not release").toContain("rule rule-a → INBOX");
    expect(
      toasts.filter((t) => t.onAction !== undefined),
      "a report was said over the half-answered press",
    ).toHaveLength(0);

    // The person presses something else: `z`, past the keep an unanswered press has for itself.
    await probe.settle(8300);
    let took = false;
    await act(async () => { took = probe.press().runArmedUndo(); });
    expect(took, "`z` kept the unanswered press past its keep").toBe(false);

    // And the newer press: one sender, its answer queued behind the slow sender's on the wire.
    const rowD = probe.get().spam.find((r) => r.sender.from.address === ADDR_D);
    expect(rowD, "the newer sender is not in Spam").toBeDefined();
    await act(async () => { probe.get().correctKept("spam", [rowD!], "ohbox"); });
    await probe.settle(200);

    // The refusal lands: the group's one report fires onto a door that is no longer its own.
    const said = toasts.length;
    await probe.settle(1000);
    const fresh = toasts.slice(said);
    const heard = fresh.filter((t) => t.message.includes("could not be moved"));
    expect(heard, "the refusal of the sender still answering was never said").toHaveLength(1);
    expect(heard[0]!.onAction, "the plain refusal carried an Undo of its own").toBeUndefined();

    // The report owes no Undo and no sentence for what stood — the newer press speaks now, and
    // what stood is where the person sees it.
    expect(toasts.filter((t) => t.onAction !== undefined), "the group raised a second Undo").toHaveLength(1);
    expect(
      toasts.filter((t) => t.message.includes(ADDR_A) || t.message.includes(ADDR_B)),
      "the report spoke for what stood although the door was taken",
    ).toHaveLength(0);

    // What stood stays; the refusal left its sender with the wire.
    expect(w.rules.get("rule-a")!.destination).toBe("INBOX");
    expect(w.msgs.get("letter-a")!.folder).toBe("INBOX");
    expect(w.rules.get("rule-b")!.destination).toBe("INBOX");
    expect(w.msgs.get("letter-b")!.folder).toBe("INBOX");
    expect(w.rules.get("rule-c")!.destination, "the refused sender's rule was forced back").toBe(QUARANTINE);
    expect(w.msgs.get("letter-c")!.folder, "the refused sender's letter was forced back").toBe(QUARANTINE);

    // The one Undo on the screen is the newer press's own, untouched — and it still takes back the
    // newer press, and nothing of the group's comes back with it.
    const dOffer = toasts.find((t) => t.onAction !== undefined);
    expect(dOffer, "the newer press raised no Undo of its own").toBeDefined();
    await act(async () => { dOffer!.onAction!(); });
    await probe.settle();
    expect(w.rules.get("rule-d")!.destination, "the newer press was not taken back").toBe(QUARANTINE);
    expect(w.msgs.get("letter-d")!.folder, "the newer press's letter did not come back").toBe(QUARANTINE);
    expect(w.rules.get("rule-a")!.destination, "the group's way back came with the newer press").toBe("INBOX");
  }, 30000);

  it("Both senders moved to Waiting even though I can't undo here", async () => {
    /* The jar refuses every routing-intents record — storage refusal, which the engine calls
       "lost". A group press whose hold is lost sends that sender at once: the rule and the letters
       really move, so the report must count both as moved back to Waiting. It says nothing of a
       refusal, offers no Undo (the journal that would carry the claim is gone), and is said once —
       with no second write after the window, since nothing was held to close later. */
    const realSet = Storage.prototype.setItem;
    const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key: string, value: string) {
      if (key.startsWith("ohmail.routing.intents.")) throw new Error("the jar refused");
      realSet.call(this, key, value);
    });
    // One answer lands late, so the report is not said over the half-answered press.
    w.delayRulePatch.set("rule-a", 1000);
    const rows = probe.get().spam.filter((r) => r.sender.from.address === ADDR_A || r.sender.from.address === ADDR_B);
    expect(rows, "the two ticked senders are not both in Spam").toHaveLength(2);

    await act(async () => {
      probe.get().correctKept("spam", rows, "askAgain");
    });
    await probe.settle(2000);

    // Both senders moved back to Waiting: their rules and their letters landed there.
    expect(w.patches, "the two releases did not both land").toEqual([
      "rule rule-a → ohmail/Screener",
      "rule rule-b → ohmail/Screener",
    ]);
    expect(w.msgs.get("letter-a")!.folder, "A's letter did not move to Waiting").toBe("ohmail/Screener");
    expect(w.msgs.get("letter-b")!.folder, "B's letter did not move to Waiting").toBe("ohmail/Screener");

    // ONE report counting both as moved, no refusal among them, and no Undo to press.
    const offers = toasts.filter((t) => t.onAction !== undefined);
    expect(offers, "a lost press still offered an Undo").toHaveLength(0);
    expect(
      toasts.filter((t) => /could not be moved/i.test(t.message)),
      "the report called a move that landed a refusal",
    ).toHaveLength(0);
    expect(
      toasts.filter((t) => /back in Waiting/i.test(t.message)),
      "the report over the two senders was not said once",
    ).toHaveLength(1);
    expect(toasts.find((t) => /back in Waiting/i.test(t.message))!.message, "that it cannot be undone").toContain("You can’t undo this change.");

    // No second write after the window: nothing was held, so nothing closes later and writes again.
    const patchesAfter = w.patches.length;
    await probe.settle(9000);
    expect(w.patches, "the lost press was written a second time").toHaveLength(patchesAfter);
    spy.mockRestore();
  }, 30000);

  it("One of the two lost presses met a refusal on the wire: the report counts the real ending, once", async () => {
    /* Both openings are refused — both presses go at once. The wire then answers one of them with a
       conflict: that sender did not move. The report counts the refusal as a refusal — never as a
       move, and never a second time through another voice — beside the one that landed. */
    const realSet = Storage.prototype.setItem;
    const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key: string, value: string) {
      if (key.startsWith("ohmail.routing.intents.")) throw new Error("the jar refused");
      realSet.call(this, key, value);
    });
    // One answer lands late, so the report is not said over the half-answered press.
    w.delayRulePatch.set("rule-b", 1000);
    w.refuseRulePatchOf = ["rule-a"];
    const rows = probe.get().spam.filter((r) => r.sender.from.address === ADDR_A || r.sender.from.address === ADDR_B);
    expect(rows, "the two ticked senders are not both in Spam").toHaveLength(2);

    await act(async () => {
      probe.get().correctKept("spam", rows, "askAgain");
    });
    await probe.settle(2000);

    // What the wire took, it took; what it refused, it left where it was.
    expect(w.patches, "the landing release did not land").toEqual(["rule rule-b → ohmail/Screener"]);
    expect(w.rules.get("rule-a")!.destination, "the refused sender's rule was written").toBe(QUARANTINE);
    expect(w.msgs.get("letter-a")!.folder, "the refused sender's letter moved").toBe(QUARANTINE);
    expect(w.msgs.get("letter-b")!.folder, "the landing sender's letter did not move").toBe("ohmail/Screener");

    // ONE report: the mover counted as moved, the refusal counted as a refusal — each once.
    const said = toasts.filter((t) => /back in Waiting|could not be moved/i.test(t.message));
    expect(said, "the report over the two answers was not said once").toHaveLength(1);
    expect(said[0]!.message, "the report did not count the sender that landed").toContain("1 sender is back in Waiting");
    expect(said[0]!.message, "the report did not count the refusal").toContain("1 sender could not be moved");
    expect(toasts.filter((t) => t.onAction !== undefined), "a lost press still offered an Undo").toHaveLength(0);
    spy.mockRestore();
  }, 30000);

  it("The jar kept the second opening only: the first sender went at once and the Undo reaches only the held one", async () => {
    /* No rule holds the first sender, so that ask-again mints a rule — and its opening is the FIRST
       record the jar meets, and refuses. That press goes at once: the rule is created and the letter
       moves. The second sender's opening is kept, so its press stands held and cancellable. The
       report counts both as back in Waiting, each once — but the Undo must reach only the held one:
       the lost press's journal is gone, and a way back built for it would claim a sender the group
       cannot take back. */
    w.add({ id: "letter-c", from: ADDR_C, folder: QUARANTINE, date: "2026-08-01T09:00:00.000Z" });
    await engine.syncOnce();
    await probe.settle();
    const realSet = Storage.prototype.setItem;
    let refusals = 0;
    const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key: string, value: string) {
      if (key.startsWith("ohmail.routing.intents.") && refusals === 0) {
        refusals++;
        throw new Error("the jar refused");
      }
      realSet.call(this, key, value);
    });
    const rowOf = (address: string): SpamRow => {
      const row = probe.get().spam.find((r) => r.sender.from.address === address);
      expect(row, `no Spam row for ${address}`).toBeDefined();
      return row!;
    };
    // The unruled sender is pressed FIRST: its opening is the first record the jar meets.
    await act(async () => {
      probe.get().correctKept("spam", [rowOf(ADDR_C), rowOf(ADDR_A)], "askAgain");
    });
    await probe.settle(2000);

    // The first sender's press went at once: its rule was created and its letter moved, each once.
    expect(w.creates.some((c) => c.startsWith(`rule ${ADDR_C}`)), "the unruled sender's rule was not created at once").toBe(true);
    expect(w.attempts.filter((a) => a.startsWith("POST move letter-c")), "the unruled sender's letter was moved more than once").toHaveLength(1);
    expect(w.msgs.get("letter-c")!.folder, "the unruled sender's letter did not move").toBe("ohmail/Screener");
    // The second sender's press is held: nothing of it has been written.
    expect(w.patches, "the held sender's rule was written before the window closed").toEqual([]);
    expect(w.msgs.get("letter-a")!.folder, "the held sender's letter moved although nothing was sent").toBe(QUARANTINE);

    // ONE report counting each sender once.
    const reports = toasts.filter((t) => /back in Waiting/i.test(t.message));
    expect(reports, "the report over the two senders was not said once").toHaveLength(1);
    expect(reports[0]!.message, "the report did not count both senders").toContain("2 senders are back in Waiting");

    // The Undo reaches only the held one: pressing it cancels the held press and leaves the lost
    // sender exactly where the wire put it.
    const offers = toasts.filter((t) => t.onAction !== undefined);
    expect(offers, "the mixed press raised no Undo of its own").toHaveLength(1);
    await act(async () => {
      offers[0]!.onAction!();
    });
    await probe.settle();
    // The held sender is cancelled: its rule and letter never moved.
    expect(w.rules.get("rule-a")!.destination, "the cancelled sender's rule was written").toBe(QUARANTINE);
    expect(w.msgs.get("letter-a")!.folder, "the cancelled sender's letter moved").toBe(QUARANTINE);
    // The lost sender's letter STAYS where the wire put it — the Undo must not claim to restore it.
    expect(w.msgs.get("letter-c")!.folder, "the Undo brought back the lost sender's letter").toBe("ohmail/Screener");
    spy.mockRestore();
  }, 30000);
});

const ADDR_E = "tick-e@example.invalid";
const ADDR_DOMAIN = "tick-dom@other.invalid";
const SCREENED = "ohmail/Screener";

/** One ruled sender A and one physically quarantined sender B with no rule — the task's seed. */
function seedCorrectionWorld(): void {
  w = new World();
  w.addRule({ id: "rule-a", kind: "sender", match: ADDR_A, destination: QUARANTINE });
  w.add({ id: "letter-a", from: ADDR_A, folder: QUARANTINE, date: "2026-08-03T09:00:00.000Z" });
  w.add({ id: "letter-b", from: ADDR_B, folder: QUARANTINE, date: "2026-08-02T09:00:00.000Z" });
}

/** A gate the test opens by hand: answers wait on it until then. */
function gate(): { closed: Promise<void>; open: () => void } {
  let open!: () => void;
  const closed = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { closed, open };
}

const successToasts = (from: number): Array<ToastOptions & { message: string }> =>
  toasts.slice(from).filter((t) => /restored/i.test(t.message));

describe("Undo owns the original press and its receipts", () => {
  let engine: OhmailEngine;
  let probe: ProbeHandle;

  beforeEach(async () => {
    // A lost write latches the durability notice for the whole session; every test here is a fresh
    // session, so the latch is cleared before it runs — one test's storage refusal must not make
    // the next test's decisions degrade.
    resetDurabilityForTest();
    installShellEnv();
    window.localStorage.clear();
    toasts.length = 0;
    seedCorrectionWorld();
    installWorld();
    engine = await pressEngine();
    probe = await mountProbe(engine);
    await probe.settle();
  });

  afterEach(async () => {
    await Promise.all(dropProbeRoots());
    window.localStorage.clear();
    await teardownShellEnv();
  });

  const ticked = () => probe.get().spam.filter(
    (r) => r.sender.from.address === ADDR_A || r.sender.from.address === ADDR_B,
  );

  /** Flush the real window without expiring the offer: pagehide commits what is held. */
  const flush = async (): Promise<void> => {
    await act(async () => {
      window.dispatchEvent(new Event("pagehide"));
    });
    await probe.settle();
  };

  it("I changed my mind about one sender. Undo the others and leave that sender alone.", async () => {
    const rows = ticked();
    expect(rows, "the two ticked senders are not both in Spam").toHaveLength(2);
    await act(async () => {
      probe.get().correctKept("spam", rows, "askAgain");
    });
    await probe.settle();
    const offers = toasts.filter((t) => t.onAction !== undefined);
    expect(offers, "the press raised no Undo of its own").toHaveLength(1);
    expect(w.patches, "the press sent a rule before the window closed").toEqual([]);

    // A new decision about A while it is still held: fresh id, same subject, a different destination.
    let replacements = 0;
    await act(async () => {
      probe.press().routing.holdRelease({
        id: "repl-a", seedId: "letter-a", address: ADDR_A, from: QUARANTINE,
        dest: "ohbox", messageIds: ["letter-a"], after: () => { replacements++; },
      });
    });
    await flush();
    expect(w.patches, "the replacement did not land").toEqual(["rule rule-a → INBOX"]);
    expect(w.rules.get("rule-a")!.destination).toBe("INBOX");

    // Undo the rest: B comes back; A is left alone — no further mutation, no echo of it.
    const said = toasts.length;
    await act(async () => {
      offers[0]!.onAction!();
    });
    await probe.settle();
    expect(w.patches, "Undo changed A again after the replacement").toEqual(["rule rule-a → INBOX"]);
    expect(w.rules.get("rule-a")!.destination, "A's new rule did not survive").toBe("INBOX");
    expect(w.msgs.get("letter-a")!.folder, "A's folder did not survive").toBe(QUARANTINE);
    expect(w.deletes, "B's created rule was not taken back").toEqual(["rule rule-made-1"]);
    expect(w.rules.has("rule-made-1"), "B's rule survived the Undo").toBe(false);
    expect(w.msgs.get("letter-b")!.folder, "B did not come back").toBe(QUARANTINE);
    expect(successToasts(said), "the Undo claimed a whole-group success over a sender it left alone").toHaveLength(0);
    expect(toasts.slice(said).filter((t) => t.message.includes(ADDR_A)),
      "the Undo echoed a sentence about the sender it left alone").toHaveLength(0);
    expect(replacements, "the replacement's own answer never came back").toBe(1);

    // Replacement of B too, where its move has already landed: zero B return moves even though the
    // replacement itself has closed and minted its own rule.
    const beforeB = toasts.length;
    await act(async () => {
      probe.get().correctKept("spam", ticked(), "askAgain");
    });
    await probe.settle();
    const offers2 = toasts.slice(beforeB).filter((t) => t.onAction !== undefined);
    expect(offers2, "the second press raised no Undo of its own").toHaveLength(1);
    await act(async () => {
      probe.press().routing.holdRelease({
        id: "repl-b", seedId: "letter-b", address: ADDR_B, from: QUARANTINE,
        dest: "screener", messageIds: ["letter-b"], after: () => undefined,
      });
    });
    await flush();
    const movedB = w.posts.filter((p) => p.startsWith("move letter-b")).length;
    const said2 = toasts.length;
    await act(async () => {
      offers2[0]!.onAction!();
    });
    await probe.settle();
    expect(w.posts.filter((p) => p.startsWith("move letter-b")).length,
      "B's letter was moved back although its press was replaced").toBe(movedB);
    expect(w.creates.filter((c) => c.includes(ADDR_B)).length,
      "the replacement of B did not close and mint its rule").toBeGreaterThanOrEqual(2);

    // With all replaced, the Undo says nothing at all — no success over a whole superseded group.
    const beforeAll = toasts.length;
    await act(async () => {
      probe.get().correctKept("spam", ticked(), "askAgain");
    });
    await probe.settle();
    const offers3 = toasts.slice(beforeAll).filter((t) => t.onAction !== undefined);
    expect(offers3, "the third press raised no Undo of its own").toHaveLength(1);
    await act(async () => {
      probe.press().routing.holdRelease({
        id: "repl-a3", seedId: "letter-a", address: ADDR_A, from: QUARANTINE,
        dest: "ohbox", messageIds: ["letter-a"], after: () => undefined,
      });
      probe.press().routing.holdRelease({
        id: "repl-b3", seedId: "letter-b", address: ADDR_B, from: QUARANTINE,
        dest: "screener", messageIds: ["letter-b"], after: () => undefined,
      });
    });
    await flush();
    const said3 = toasts.length;
    await act(async () => {
      offers3[0]!.onAction!();
    });
    await probe.settle();
    expect(successToasts(said3), "an all-replaced press spoke a success").toHaveLength(0);
  }, 30000);

  it("I took it back before the last letter moved. Please don't make either rule.", async () => {
    const g = gate();
    w.moveGate = g.closed;
    const mutateSpy = vi.spyOn(engine, "mutate");
    const rows = ticked();
    expect(rows).toHaveLength(2);
    await act(async () => {
      probe.get().correctKept("spam", rows, "askAgain");
    });
    await probe.settle(200);
    // The report is not out (the last letter has not moved), and `z` is pressed before any report.
    let took = false;
    await act(async () => {
      took = probe.press().runArmedUndo();
    });
    expect(took, "`z` found no act to keep for the press that was still answering").toBe(true);

    // Past the undo window, the answer still blocked: neither rule may have been submitted.
    await probe.settle(8500);
    const ruleWrites = mutateSpy.mock.calls
      .map(([m]) => m)
      .filter((m) => m.kind === "rule_create" || m.kind === "rule_update");
    expect(ruleWrites, "a rule was submitted although the person took the press back").toHaveLength(0);

    // Open the gate: the one move that succeeds returns once, and nothing else is raised.
    g.open();
    await probe.settle();
    expect(w.msgs.get("letter-b")!.folder, "the successful move did not return once").toBe(QUARANTINE);
    expect(w.rules.get("rule-a")!.destination, "A's rule was made although the press was taken back").toBe(QUARANTINE);
    expect(w.attempts.filter((a) => a.includes("rule ")), "a rule request was made").toEqual([]);
    const afterUndo = toasts.filter((t) => t.onAction !== undefined);
    expect(afterUndo, "the fired Undo left a fresh offer behind").toHaveLength(0);
    let again = true;
    await act(async () => {
      again = probe.press().runArmedUndo();
    });
    expect(again, "a repeated `z` sent the press again").toBe(false);
    mutateSpy.mockRestore();
  }, 30000);

  it("I still have the full time to undo when the last answer arrives.", async () => {
    w.moveDelayMs = 3000;
    const rows = ticked();
    expect(rows).toHaveLength(2);
    await act(async () => {
      probe.get().correctKept("spam", rows, "askAgain");
    });
    // The last answer (B's move) lands at 3000; the report is said then and the undo window runs.
    await probe.settle(3100);
    const offers = toasts.filter((t) => t.onAction !== undefined);
    expect(offers, "the report was not said once the last answer arrived").toHaveLength(1);
    // The press's slowness is behind us: the report has landed. The undo's own reversal is a new
    // write, and must not inherit the delay that only stood in for the last answer arriving.
    w.moveDelayMs = 0;
    // At press + UNDO_MS + 100, inside the report's window, undo: neither rule is submitted.
    await probe.settle(5000);
    await act(async () => {
      offers[0]!.onAction!();
    });
    await probe.settle();
    expect(w.attempts.filter((a) => a.startsWith("PATCH rule")), "A's PATCH was submitted").toEqual([]);
    expect(w.attempts.filter((a) => a.startsWith("POST rule")), "B's rule POST was submitted").toEqual([]);
    expect(w.msgs.get("letter-b")!.folder, "the moved letter did not come home").toBe(QUARANTINE);

    // An ordinary expiry without Undo commits the press once.
    w.moveDelayMs = 0;
    const beforeExpiry = toasts.length;
    await act(async () => {
      probe.get().correctKept("spam", ticked(), "askAgain");
    });
    await probe.settle();
    expect(toasts.slice(beforeExpiry).filter((t) => t.onAction !== undefined), "the press raised no Undo").toHaveLength(1);
    await probe.settle(8500);
    expect(w.attempts.filter((a) => a.startsWith("PATCH rule rule-a")), "the press did not commit A's rule once")
      .toHaveLength(1);
    expect(w.attempts.filter((a) => a.startsWith("POST rule")).length, "the press did not commit B's rule")
      .toBeGreaterThanOrEqual(1);
  }, 30000);

  it("I decided three waiting senders in Spam and the last answer came late: I still have the full time to undo", async () => {
    // Three senders, two kinds of press: A is released as this world derives it and its answer
    // lands late on the wire, while B and C are pressed as FIXTURE rows carry them — the demo
    // world's rows are not derived, and a press DECIDES those: their decisions are armed at the
    // press with a clock of their own. The report waits for A's answer — and when it lands, the
    // armed decisions keep a full window from the REPORT's moment, not from the press's: the
    // person still has the full time to undo, decisions and all.
    w.add({ id: "letter-c", from: ADDR_C, folder: QUARANTINE, date: "2026-08-01T09:00:00.000Z" });
    await engine.syncOnce();
    await probe.settle();
    w.delayRulePatch.set("rule-a", 3000);
    const spamRows = probe.get().spam;
    const rowOf = (address: string): SpamRow => {
      const row = spamRows.find((r) => r.sender.from.address === address);
      expect(row, `no Spam row for ${address}`).toBeDefined();
      return row!;
    };
    // The world derives every row; a press decides a row only where the row is a fixture — the
    // demo world's shape, which carries derived false. B and C are pressed as fixture rows: the
    // same letters, the same addresses, and only the flag a fixture row carries.
    const asFixture = (row: SpamRow): SpamRow =>
      ({ ...row, sender: { ...row.sender, derived: false } }) as unknown as SpamRow;
    const rows = [rowOf(ADDR_A), asFixture(rowOf(ADDR_B)), asFixture(rowOf(ADDR_C))];
    // A decision's durable intent: the journal it is armed in until it is committed or taken back.
    const armed = () => Object.keys(window.localStorage).filter((k) => k.startsWith("ohmail.screener.intents"));

    await act(async () => {
      probe.get().correctKept("spam", rows, "ohbox");
    });
    // The decisions are armed at the press; the report is said once A's late answer arrives.
    await probe.settle(3400);
    const offers = toasts.filter((t) => t.onAction !== undefined);
    expect(offers, "the report was not said once the last answer arrived").toHaveLength(1);

    // Past the decisions' own clock at the press (press + COMMIT_MS) and still inside the report's
    // window: the decisions STAND — their intent is still armed in the journal, not committed, and
    // none has been given up on — because the report's moment restarted their clock. Were the press
    // clock left to run, they would have committed here and been refused.
    await probe.settle(6000);
    expect(armed(), "the armed decisions were committed although the press could still be taken back").toHaveLength(1);
    expect(
      toasts.filter((t) => t.message.includes("back in Waiting")),
      "a decision was given up on although the press could still be taken back",
    ).toHaveLength(0);

    // The Undo takes the whole press back: the decisions are cancelled out of the journal, A is
    // restored, and B and C never left their Quarantine.
    await act(async () => {
      offers[0]!.onAction!();
    });
    await probe.settle();
    expect(armed(), "the Undo did not take the decisions back").toHaveLength(0);
    expect(w.rules.get("rule-a")!.destination, "A's rule did not come back").toBe(QUARANTINE);
    expect(w.msgs.get("letter-a")!.folder, "A's letter did not come back").toBe(QUARANTINE);
    expect(w.msgs.get("letter-b")!.folder, "B's letter moved although the press was taken back").toBe(QUARANTINE);
    expect(w.msgs.get("letter-c")!.folder, "C's letter moved although the press was taken back").toBe(QUARANTINE);
  }, 30000);

  it("One letter couldn't move. Undo the one that did.", async () => {
    // B has no rule and three letters, so its release to the Ohbox is three bare moves. The wire
    // refuses the second with a SYNCHRONOUS throw — not a rejected promise, which the release
    // already answers. That throw used to abort the whole bag: the third letter was never even
    // attempted, and the press answered a refusal for the sender instead of counting what moved.
    w.add({ id: "letter-b2", from: ADDR_B, folder: QUARANTINE, date: "2026-08-01T09:00:00.000Z" });
    w.add({ id: "letter-b3", from: ADDR_B, folder: QUARANTINE, date: "2026-07-31T09:00:00.000Z" });
    await engine.syncOnce();
    await probe.settle();
    const rows = ticked();
    expect(rows, "the two ticked senders are not both in Spam").toHaveLength(2);
    const bLetters = ["letter-b", "letter-b2", "letter-b3"];
    const realMutate = engine.mutate.bind(engine);
    let forward = 0;
    const spy = vi.spyOn(engine, "mutate").mockImplementation((m, opts) => {
      if (m.kind === "move" && m.folder === "INBOX") {
        forward += 1;
        if (forward === 2) throw new Error("the move was refused");
      }
      return realMutate(m, opts);
    });
    await act(async () => {
      probe.get().correctKept("spam", rows, "ohbox");
    });
    await probe.settle();
    // The whole bag was put to the wire: every letter's move was attempted, in order, so the
    // refusal of the second cannot leave the third untried.
    const moveAttempts = spy.mock.calls.map(([m]) => m).filter((m) => m.kind === "move" && m.folder === "INBOX");
    expect(moveAttempts, "the bag did not put every letter's move to the wire").toHaveLength(3);
    const moved = bLetters.filter((id) => w.msgs.get(id)!.folder === "INBOX");
    const left = bLetters.filter((id) => w.msgs.get(id)!.folder === QUARANTINE);
    expect(moved, "the letters that stood did not move").toHaveLength(2);
    expect(left, "more than the one refused letter stayed behind").toHaveLength(1);
    expect(w.attempts.filter((a) => a.startsWith(`POST move ${left[0]} `)), "the refused letter was sent").toHaveLength(0);
    // The Undo takes back the letters that stood — and the one that moved before the throw with
    // them — and A's release beside them.
    const offers = toasts.filter((t) => t.onAction !== undefined);
    expect(offers, "the press raised no Undo").toHaveLength(1);
    await act(async () => {
      offers[0]!.onAction!();
    });
    await probe.settle();
    for (const id of moved) {
      expect(w.msgs.get(id)!.folder, `${id} did not come home`).toBe(QUARANTINE);
    }
    expect(w.msgs.get("letter-a")!.folder, "A's letter did not come home").toBe(QUARANTINE);
    expect(w.rules.get("rule-a")!.destination, "A's rule did not come home").toBe(QUARANTINE);
    // B is the one sender counted as not moved, said once, and no rule was made for it.
    expect(toasts.filter((t) => /could not be moved/i.test(t.message)), "the refusal was not counted once").toHaveLength(1);
    expect([...w.rules.values()].filter((r) => r.match === ADDR_B), "a rule was made for B").toHaveLength(0);
    spy.mockRestore();
  }, 30000);

  it("Take away the Waiting rule you just made, even if its answer is late.", async () => {
    const g = gate();
    w.ruleGate = g.closed;
    const rows = ticked();
    expect(rows).toHaveLength(2);
    await act(async () => {
      probe.get().correctKept("spam", rows, "askAgain");
    });
    await probe.settle();
    const offers = toasts.filter((t) => t.onAction !== undefined);
    expect(offers, "the press raised no Undo of its own").toHaveLength(1);

    // Flush after the report: A's rule PATCH lands, B's rule POST is submitted then held at the gate.
    await flush();
    expect(w.attempts.filter((a) => a.startsWith("POST rule")), "B's rule was not submitted at the flush").toHaveLength(1);
    expect(w.patches, "A's rule did not land at the flush").toEqual(["rule rule-a → " + SCREENED]);

    // Ask for Undo while the answer is late: no guessed DELETE before the answer arrives.
    await act(async () => {
      offers[0]!.onAction!();
    });
    await probe.settle();
    expect(w.deletes, "the Undo guessed a DELETE before the answer arrived").toEqual([]);
    expect(w.attempts.filter((a) => a.startsWith("DELETE rule")), "a DELETE was attempted before the answer").toEqual([]);

    // Answer 201 with a distinct server id: exactly one DELETE of that id, letters home, A restored.
    g.open();
    await probe.settle();
    expect(w.deletes, "the created rule was not taken back by its server id").toEqual(["rule rule-made-1"]);
    expect(w.rules.has("rule-made-1"), "the Waiting rule survived the Undo").toBe(false);
    expect(w.msgs.get("letter-a")!.folder, "A's letter did not come home").toBe(QUARANTINE);
    expect(w.msgs.get("letter-b")!.folder, "B's letter did not come home").toBe(QUARANTINE);
    expect(w.patches.filter((p) => p.startsWith("rule rule-a")), "A was not restored by one reverse PATCH").toHaveLength(2);
  }, 30000);

  it.each([
    ["the rule the press made", "rule-made-1", "B"],
    ["the rule the press changed", "rule-a", "A"],
  ])("I changed %s in another window: the Undo leaves that sender alone", async (_what, ruleId, who) => {
    const rows = ticked();
    await act(async () => {
      probe.get().correctKept("spam", rows, "askAgain");
    });
    await probe.settle();
    const offers = toasts.filter((t) => t.onAction !== undefined);
    expect(offers).toHaveLength(1);
    await flush();
    await probe.settle();
    // Another window files the sender to News, and this device hears of it.
    const row = { ...w.rules.get(ruleId)!, destination: "ohmail/News" };
    w.rules.set(ruleId, row);
    w.log.push({ type: "rule", op: "update", id: ruleId, seq: ++w.seq, updatedAt: ISO, entity: w.ruleEntityOf(row) });
    await engine.syncOnce();
    await probe.settle();
    const said = toasts.length;
    await act(async () => {
      offers[0]!.onAction!();
    });
    await probe.settle();
    expect(w.rules.get(ruleId)?.destination, "the newer decision was taken back").toBe("ohmail/News");
    const [theirs, others] = who === "A" ? ["letter-a", "letter-b"] : ["letter-b", "letter-a"];
    expect(w.msgs.get(theirs)!.folder, "a letter of that sender was moved").toBe(SCREENED);
    expect(w.msgs.get(others)!.folder, "the other sender did not come home").toBe(QUARANTINE);
    expect(toasts.slice(said).map((t) => t.message).join(" "), "the Undo says that both are back").not.toMatch(/2 senders restored/);
  }, 30000);

  it("I deleted the rule the press made in another window: the Undo leaves that sender alone", async () => {
    const rows = ticked();
    await act(async () => {
      probe.get().correctKept("spam", rows, "askAgain");
    });
    await probe.settle();
    const offers = toasts.filter((t) => t.onAction !== undefined);
    await flush();
    await probe.settle();
    await engine.syncOnce();
    w.rules.delete("rule-made-1");
    w.log.push({ type: "rule", op: "delete", id: "rule-made-1", seq: ++w.seq, updatedAt: ISO, entity: null });
    await engine.syncOnce();
    await probe.settle();
    await act(async () => {
      offers[0]!.onAction!();
    });
    await probe.settle();
    expect(w.deletes, "a rule that is gone was deleted again").toEqual([]);
    expect(w.msgs.get("letter-b")!.folder, "a letter of that sender was moved").toBe(SCREENED);
    expect(w.msgs.get("letter-a")!.folder, "the other sender did not come home").toBe(QUARANTINE);
  }, 30000);

  it("Keep my existing rule when you put my letters back.", async () => {
    // Five senders, five endings: A stands, B's creation meets an existing rule (200), C's PATCH is
    // refused, D's commit plan comes up empty under a domain rule, E's creation waits on the organizer.
    w.addRule({ id: "rule-c", kind: "sender", match: ADDR_C, destination: QUARANTINE });
    w.add({ id: "letter-c", from: ADDR_C, folder: QUARANTINE, date: "2026-08-01T09:00:00.000Z" });
    w.addRule({ id: "rule-d", kind: "sender", match: ADDR_DOMAIN, destination: QUARANTINE });
    w.add({ id: "letter-d", from: ADDR_DOMAIN, folder: QUARANTINE, date: "2026-07-31T09:00:00.000Z" });
    w.add({ id: "letter-e", from: ADDR_E, folder: QUARANTINE, date: "2026-07-30T09:00:00.000Z" });
    await engine.syncOnce();
    await probe.settle();
    w.refuseRulePatchOf = ["rule-c"];
    w.ruleScript = (match, destination) => {
      if (match === ADDR_B) {
        // 200 for an existing rule, with a changed row and a sync sequence — never a fresh creation.
        const row: RuleRow = { id: "rule-existing-b", kind: "sender", match, destination };
        w.rules.set(row.id, row);
        w.log.push({ type: "rule", op: "update", id: row.id, seq: ++w.seq, updatedAt: ISO, entity: w.ruleEntityOf(row) });
        return new Response(JSON.stringify(w.ruleEntityOf(row)),
          { status: 200, headers: { "content-type": "application/json", "X-Sync-Seq": String(w.seq) } });
      }
      // 202 for the organizer's wait — a pending answer, not a creation.
      return new Response(JSON.stringify({ pending: true, holder: { name: "the family machine" } }),
        { status: 202, headers: { "content-type": "application/json" } });
    };

    const rows = probe.get().spam.filter(
      (r) =>
        r.sender.from.address === ADDR_A || r.sender.from.address === ADDR_B ||
        r.sender.from.address === ADDR_C || r.sender.from.address === ADDR_DOMAIN ||
        r.sender.from.address === ADDR_E,
    );
    expect(rows, "the five ticked senders are not all in Spam").toHaveLength(5);
    await act(async () => {
      probe.get().correctKept("spam", rows, "askAgain");
    });
    await probe.settle();
    const offers = toasts.filter((t) => t.onAction !== undefined);
    expect(offers, "the press raised no Undo of its own").toHaveLength(1);

    // A domain rule arrives after the press: D's commit plan comes up empty under it.
    w.addRule({ id: "rule-dom", kind: "domain", match: "other.invalid", destination: QUARANTINE });
    await engine.syncOnce();
    await probe.settle();
    await flush();
    await probe.settle();

    // At the flush: C's release is attempted once and refused; D's plan comes up empty and writes
    // nothing; B's creation meets an existing rule (200), which is never a fresh creation to delete.
    expect(w.attempts.filter((a) => a === "PATCH rule rule-c → " + SCREENED), "C's release was not attempted once").toHaveLength(1);
    expect(w.rules.get("rule-c")!.destination, "C's refused release changed the rule").toBe(QUARANTINE);
    expect(w.attempts.filter((a) => a.startsWith("PATCH rule rule-d")), "D's empty plan wrote a rule").toEqual([]);
    expect(w.rules.has("rule-existing-b"), "B's existing rule did not arrive").toBe(true);
    expect(w.deletes, "a rule was deleted at the flush").toEqual([]);

    const said = toasts.length;
    await act(async () => {
      offers[0]!.onAction!();
    });
    await probe.settle();
    // No speculative reverse PATCH for the refused (C), empty (D) or organizer (E) senders.
    expect(w.attempts.filter((a) => a.startsWith("PATCH rule rule-c")).length,
      "the Undo generated a speculative reverse PATCH for the refused sender").toBe(1);
    expect(w.attempts.filter((a) => a.startsWith("PATCH rule rule-d")), "the Undo reversed D's empty plan").toEqual([]);
    expect(w.deletes.filter((d) => d.includes("rule-existing-b")), "B's existing rule was deleted by the Undo").toEqual([]);
    // The legitimate independent move reversals carry the letters that moved: A's rides the reverse
    // PATCH, B's and E's their own move inverse; C's and D's never moved.
    expect(w.msgs.get("letter-a")!.folder, "A's letter did not come home").toBe(QUARANTINE);
    expect(w.msgs.get("letter-b")!.folder, "B's letter did not come home").toBe(QUARANTINE);
    expect(w.msgs.get("letter-e")!.folder, "E's letter did not come home").toBe(QUARANTINE);
    expect(w.msgs.get("letter-c")!.folder, "C's letter moved although its release was refused").toBe(QUARANTINE);
    expect(w.msgs.get("letter-d")!.folder, "D's letter moved although its plan was empty").toBe(QUARANTINE);
    expect(successToasts(said), "the Undo claimed a whole-group success over senders it could not reverse").toHaveLength(0);
  }, 30000);
});