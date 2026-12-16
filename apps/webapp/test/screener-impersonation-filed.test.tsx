/** @vitest-environment jsdom */
import type { AutoFiledItemWire, EngineMessage } from "@ohmail/wire";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { within } from "@testing-library/react";
import {
  OhmailEngine, MemoryMirrorStore, type SyncChange,
} from "@ohmail/client-engine";
import { createEngine } from "../app/shell/engine-config.js";
import { impersonationSeenKey } from "@ohmail/app-logic/screener/impersonation-filed";
import { setStorageOwner } from "@ohmail/app-logic/storage/storage-owner";
import { act, installShellEnv, mailbox, mountShell, teardownShellEnv, tick } from "./fixtures/live-walk-shell.js";

const NOW = new Date(Date.UTC(2026, 10, 9, 12));
const earlier = (hours: number) => new Date(NOW.getTime() - hours * 60 * 60 * 1000).toISOString();
let seq = 0;

function held(id: string, from: string, folder: EngineMessage["folder"] = "ohmail/Screener"): EngineMessage {
  return {
    id, accountId: "acct_live_1", mailboxId: "mb_1", threadId: null, messageIdHeader: null,
    subject: `Subject ${id}`, from: { name: null, address: from }, to: [], cc: [],
    date: earlier(3), folder, snippet: `snippet ${id}`, unread: true,
    hasAttachments: false, attachmentCount: 0,
    sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
    triage: null, labels: [], remoteContent: "none", updatedAt: earlier(3),
  };
}

const PHISH: AutoFiledItemWire = {
  messageId: "p1", from: "billing@hosting-renewals.example", subject: "Erinnerung: Zahlungsinformationen",
  to: "ohmail/Quarantine", filedAt: earlier(1), why: "impersonation", brand: "Metanet",
};
const ACT: AutoFiledItemWire = {
  messageId: "a1", from: "deals@shop.example", subject: "Sale", to: "ohmail/Quarantine",
  filedAt: earlier(0.5), why: null, brand: null,
};
const LATER_PHISH: AutoFiledItemWire = {
  messageId: "p2", from: "accounts@hostwerk-billing.example", subject: "Later filing", to: "ohmail/Quarantine",
  filedAt: earlier(0.5), why: "impersonation", brand: "Hostwerk",
};

const seenPhish = JSON.stringify({
  through: "",
  letters: { [PHISH.messageId]: Date.parse(PHISH.filedAt) + 24 * 60 * 60 * 1000 },
});

let filed: AutoFiledItemWire[] = [];
let undone: Array<readonly string[]> = [];
/** What the next pull carries, and how many times the line's list was read. */
let incoming: SyncChange[] = [];
let reads = 0;
/** Set, the next reads wait for it: a read still in the air when more filings land. */
let gate: Promise<void> | null = null;

async function engineWith(door: boolean): Promise<OhmailEngine> {
  const store = new MemoryMirrorStore();
  await store.load();
  await store.applyChanges([held("m0", "stranger@example.test")].map((m): SyncChange => ({
    type: "message", op: "create", id: m.id, seq: ++seq, updatedAt: m.updatedAt, entity: m,
  })));
  return new OhmailEngine({
    store,
    now: () => NOW,
    adapter: {
      sync: async () => ({
        changes: { creates: incoming.splice(0), updates: [], moves: [], deletes: [] },
        cursor: store.getCursor(), hasMore: false, serverTime: NOW.toISOString(),
      }),
      mutate: async () => ({ changes: [], seq: null }),
      fetchBody: async () => null,
      ...(door
        ? {
          autoFiled: async () => {
            reads++;
            if (gate !== null) await gate;
            return { items: filed, more: false };
          },
          undoAutoFiled: async (ids: readonly string[]) => {
            undone.push(ids);
            filed = filed.filter((i) => !ids.includes(i.messageId));
            return { putBack: [...ids], requested: [] };
          },
        }
        : {}),
    } as never,
  });
}

const ACCOUNT = "acct_live_1";
let host: HTMLElement;

beforeEach(() => {
  installShellEnv();
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  window.localStorage.clear();
  seq = 0;
  filed = [PHISH, ACT];
  undone = [];
  incoming = [];
  reads = 0;
  gate = null;
});

afterEach(async () => {
  await teardownShellEnv();
  setStorageOwner(null);
});

const created = (m: EngineMessage): SyncChange =>
  ({ type: "message", op: "create", id: m.id, seq: ++seq, updatedAt: m.updatedAt, entity: m });

async function pull(engine: OhmailEngine): Promise<void> {
  await act(async () => { await engine.syncOnce(); });
  await flush();
}

async function flush(): Promise<void> {
  for (let i = 0; i < 12; i++) await act(async () => { await Promise.resolve(); });
}

async function mount(engine: OhmailEngine, scope = ACCOUNT): Promise<void> {
  vi.setSystemTime(NOW);
  setStorageOwner(scope);
  window.location.hash = "#/screener";
  host = await mountShell([mailbox({
    id: "mb_1", lastSyncAt: NOW.toISOString(), organizerRole: "organizer", organizeConsentedAt: NOW.toISOString(),
  })], {
    engine, resolveOwner: async () => ({ kind: "owner", accountId: scope }),
    suggestWire: "none", junkWire: "none",
  });
  await tick(50);
}

async function remount(engine: OhmailEngine, scope = ACCOUNT) {
  await teardownShellEnv();
  installShellEnv();
  await mount(engine, scope);
}

const TITLE = "1 letter in Spam poses as a company.";
const lead = () => within(host).queryByRole("button", {
  name: /letters? in Spam poses? as/,
});
const button = (name: string) => within(host).getByRole("button", { name });
const REVIEW_TITLE = TITLE.slice(0, -1);
const review = () => within(document.body).getByRole("dialog", { name: REVIEW_TITLE });

const press = async (el: HTMLElement): Promise<void> => {
  await act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
  await flush();
};

describe("the Screener's line for letters filed to Spam for claiming a company", () => {
  it("shows each new impersonation filing with its reason and Put back", async () => {
    await remount(await engineWith(true));
    expect(lead()?.textContent).toBe(TITLE);
    expect(lead()?.parentElement?.textContent ?? "").not.toContain("deals@shop.example");
    await press(button(TITLE));
    const text = review().textContent ?? "";
    expect(text).toContain("billing@hosting-renewals.example");
    expect(text).toContain("Erinnerung: Zahlungsinformationen");
    expect(text).toContain("This message claims to be from Metanet, but hosting-renewals.example isn't one of Metanet's addresses.");
    await press(within(review()).getByRole("button", { name: "Put back" }));
    expect(undone).toEqual([["p1"]]);
    expect(lead(), "the line stays after its letter went back").toBeNull();
  });

  it("opens the unseen batch instead of older reviewed filings", async () => {
    filed = [PHISH, LATER_PHISH, ACT];
    localStorage.setItem(impersonationSeenKey(ACCOUNT), PHISH.filedAt);
    await remount(await engineWith(true));
    expect(lead()?.textContent).toBe(TITLE);
    await press(button(TITLE));
    // The review's own title carries the line's count: the batch, not every claimed letter still in Spam.
    const text = review().textContent ?? "";
    expect(text).toContain("Later filing");
    expect(text).not.toContain("Erinnerung: Zahlungsinformationen");
  });

  it("closes the review, then opens the pressed letter's sender on the Spam shelf", async () => {
    const engine = await engineWith(true);
    await remount(engine);
    incoming = [created(held(PHISH.messageId, PHISH.from!, "ohmail/Quarantine"))];
    await pull(engine);
    await press(button(TITLE));
    await press(within(review()).getByRole("button", { name: /billing@hosting-renewals\.example/ }));
    await tick(50);
    expect(within(document.body).queryByRole("dialog", { name: REVIEW_TITLE }), "the review stayed over the letter").toBeNull();
    expect(window.location.hash).toBe("#/screener/spam");
    expect(host.querySelector('.oh-row[data-open]')?.textContent ?? "", "the letter's sender is not open").toContain(
      "hosting-renewals.example",
    );
  });

  it("marks the reviewed batch on this device until a newer filing", async () => {
    const engine = await engineWith(true);
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    await mount(engine);
    await tick(5000);
    expect(lead(), "a hidden Screener lost the filing line").not.toBeNull();
    expect(localStorage.getItem(impersonationSeenKey(ACCOUNT))).toBeNull();
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    await press(button(TITLE));
    expect(localStorage.getItem(impersonationSeenKey(ACCOUNT))).toBe(seenPhish);
    await press(within(review()).getByRole("button", { name: "Hide" }));
    expect(lead(), "closing the seen review left its line behind").toBeNull();
    const manual = held("manual", "manual@elsewhere.invalid", "ohmail/Quarantine");
    filed = [...filed, { ...ACT, messageId: manual.id, from: manual.from.address }];
    incoming = [
      created(held(PHISH.messageId, PHISH.from!, "ohmail/Quarantine")),
      created(held(ACT.messageId, ACT.from!, "ohmail/Quarantine")),
      created({ ...manual, placeDecided: true }),
    ];
    await pull(engine);
    const segments = within(host).getByRole("group", { name: "Screener sections" });
    await press(within(segments).getByRole("button", { name: /^Spam/ }));
    const spam = within(within(host).getByRole("list", { name: "Screener" }));
    expect(spam.getByRole("button", { name: /Subject p1/ }).parentElement!.textContent).toContain("Auto-detected");
    expect(spam.getByRole("button", { name: /Subject a1/ }).parentElement!.textContent).toContain("Auto-detected");
    expect(spam.getByRole("button", { name: /Subject manual/ }).parentElement!.textContent).not.toContain("Auto-detected");
    await remount(engine);
    expect(lead(), "the same letters returned after the next visit").toBeNull();
    filed = [...filed, { ...PHISH, messageId: "p2", filedAt: earlier(0.25) }];
    await remount(engine);
    expect(lead()?.textContent).toBe(TITLE);
    const go = async (hash: string) => {
      await act(async () => {
        window.location.hash = hash;
        window.dispatchEvent(new HashChangeEvent("hashchange"));
      });
      await tick(300);
    };
    await go("#/ohbox");
    expect(host.querySelector("[data-screener-list]")).toBeNull();
    await go("#/screener");
    expect(host.querySelector("[data-screener-list]")).not.toBeNull();
    expect(lead()).toBeNull();
  });

  it("a letter the organizer files while the Screener is open shows in the line and Review at once", async () => {
    filed = [ACT];
    const engine = await engineWith(true);
    await mount(engine);
    expect(lead()).toBeNull();
    filed = [PHISH, ACT];
    incoming = [created(held("p1", PHISH.from!, "ohmail/Quarantine"))];
    await pull(engine);
    expect(lead()?.textContent).toBe(TITLE);
    await press(button(TITLE));
    expect(review().textContent ?? "").toContain("billing@hosting-renewals.example");
    expect(review().textContent ?? "").toContain("Erinnerung: Zahlungsinformationen");
    expect(undone).toEqual([]);
    await press(within(review()).getByRole("button", { name: "Put back" }));
    expect(undone).toEqual([["p1"]]);
  });

  it("a filing after the opened batch was put back brings the line back", async () => {
    filed = [PHISH, ACT];
    const engine = await engineWith(true);
    await mount(engine);
    await press(button(TITLE));
    await press(within(review()).getByRole("button", { name: "Put back" }));
    expect(undone).toEqual([["p1"]]);
    expect(lead(), "the batch went back, so nothing is shown").toBeNull();
    filed = [LATER_PHISH, ACT];
    incoming = [created(held("p2", LATER_PHISH.from!, "ohmail/Quarantine"))];
    await pull(engine);
    expect(lead()?.textContent).toBe(TITLE);
  });

  it("asks again only when Spam's letters change, and once for filings landing during a read", async () => {
    filed = [ACT];
    const engine = await engineWith(true);
    await mount(engine);
    const first = reads;
    incoming = [created(held("m9", "another@example.test"))];
    await pull(engine);
    expect(reads, "a pull that filed nothing to Spam asked again").toBe(first);
    let open!: () => void;
    gate = new Promise<void>((r) => { open = r; });
    for (const id of ["q1", "q2", "q3"]) {
      incoming = [created(held(id, `${id}@example.test`, "ohmail/Quarantine"))];
      await pull(engine);
    }
    expect(reads, "each filing during the read asked on its own").toBe(first + 1);
    filed = [PHISH, ACT];
    gate = null;
    await act(async () => { open(); });
    await flush();
    expect(reads, "the filings during the read were not asked about after it").toBe(first + 2);
    expect(lead()?.textContent).toBe(TITLE);
  });

  it("a door that cannot say draws nothing", async () => {
    await mount(await engineWith(false));
    expect(lead()).toBeNull();
  });

  it("the engine the product builds carries both calls through its gate", () => {
    const engine = createEngine(false, { NEXT_PUBLIC_API_BASE: "/api" });
    const adapter = (engine as unknown as { adapter: Record<string, unknown> }).adapter;
    expect(typeof adapter.autoFiled).toBe("function");
    expect(typeof adapter.undoAutoFiled).toBe("function");
  });

  it("keeps the seen mark with its mailbox scope when storage owner changes", async () => {
    const A = "mailbox-aaaa1111";
    const B = "mailbox-bbbb2222";
    try {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
      await mount(await engineWith(true), A);
      setStorageOwner(B);
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
      await press(button(TITLE));
      expect(localStorage.getItem(impersonationSeenKey(A)), "the mark was not kept for its own mount").toBe(seenPhish);
      expect(localStorage.getItem(impersonationSeenKey(B)), "another mailbox's mark was written").toBeNull();
      await remount(await engineWith(true), B);
      expect(lead()?.textContent, "another mailbox's line was acknowledged")
        .toBe(TITLE);
    } finally {
      setStorageOwner(null);
      localStorage.removeItem(impersonationSeenKey(A));
    }
  });
});
