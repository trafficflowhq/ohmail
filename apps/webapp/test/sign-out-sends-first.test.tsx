/** @vitest-environment jsdom */
/**
 * SIGNING OUT WHILE A SEND WAITS. A pressed send stays on this browser's outbox for its undo window, and a sign-out
 * wipes that outbox and refuses every request from its press on. Without a hold, Send and then Sign out inside the
 * window wiped the letter unsent, and nothing said so. The press is held for the send, as a restart is: the window
 * ends, the letter is handed to the server, and the sign-out runs after its answer. Driven through the real
 * `signOut`, the real send machine and its relay; only the door (`auth`) and the mail server are doubles.
 */
import type { EngineMutation } from "@ohmail/wire";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { NextIntlClientProvider, useTranslations, type AbstractIntlMessages } from "next-intl";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import {
  IndexedDbMirrorStore,
  MemoryMirrorStore,
  MutationRejectedError,
  OhmailEngine,
} from "@ohmail/client-engine";
import { sendWaits } from "@ohmail/app-logic/doors/app-update";
import { readOwnerMarker } from "@ohmail/app-logic/storage/owner-cookie";
import { scheduleLabel } from "@ohmail/app-logic/text/format";
import type { Translator } from "@ohmail/app-logic/text/translator";
import { useSendText } from "@ohmail/app-logic/writing/mail-send-text";
import {
  COMPOSE_SEND_KEY,
  useMailSend,
  type MailSendApi,
  type SendState,
} from "@ohmail/app-logic/writing/mail-send";
import { SendWaitsRelay } from "../../../packages/app/src/mail/ground/SendWaitsRelay.js";
import en from "../messages/en.json";
import type { SignOutResult } from "../app/sign-out";

(globalThis as unknown as { React: unknown }).React = React;
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = React.createElement;
const act = (React as unknown as { act: (cb: () => Promise<void> | void) => Promise<void> }).act;

const ACCOUNT = "11111111-1111-4111-8111-111111111111";
const OTHER_ACCOUNT = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2026-12-02T09:00:00.000Z");
/** Longer than any case runs: only the hold can end this window. */
const WINDOW_MS = 10 * 60 * 1000;

type Logout = typeof import("../app/api-client").auth.logout;
/** What the sign-out door was asked, with how many letters the server had been handed by then. */
const doorAsked: number[] = [];
const delivered: string[] = [];
const mockLogout = vi.fn<Logout>(async () => {
  doorAsked.push(delivered.length);
});
vi.mock("../app/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../app/api-client")>()),
  auth: {
    logout: mockLogout,
    clearLogoutCookies: () => {
      document.cookie = "tf_owner=; Path=/; Max-Age=0";
      document.cookie = "tf_family=; Path=/; Max-Age=0";
    },
    armLogoutOnLeave: () => undefined,
  },
}));

const PARENT = {
  id: "m-1",
  accountId: ACCOUNT,
  mailboxId: "mb",
  threadId: null,
  messageIdHeader: "<m-1@fake.test>",
  subject: "Glaze delivery",
  from: { name: "Giulia", address: "giulia@fake.test" },
  to: [],
  cc: [],
  date: NOW.toISOString(),
  folder: "INBOX",
  snippet: "",
  unread: false,
  hasAttachments: false,
  attachmentCount: 0,
  sensitivity: {
    sensitive: false,
    category: null,
    no_ai: false,
    no_forward: false,
    no_kb: false,
    priority: false,
  },
  triage: null,
  labels: [],
  remoteContent: "none",
  updatedAt: NOW.toISOString(),
};
const REPLY = {
  kind: "mail_send",
  inReplyTo: "m-1",
  body: "Thursday before noon is good.",
  subject: "Re: Glaze delivery",
  to: [{ name: null, address: "giulia@fake.test" }],
  mailboxId: "mb",
};

let root: Root | null = null;
const net: { offline: boolean; hold: Promise<void> | null } = { offline: false, hold: null };
/** The jar's marker at each moment a letter reached the server. */
const markerAtDelivery: string[] = [];

/** The mail server behind the account's session: from the sign-out's marker on it is asked nothing. */
async function world(store: MemoryMirrorStore | IndexedDbMirrorStore = new MemoryMirrorStore()) {
  await store.load();
  await store.applyChanges([
    { type: "message", op: "create", id: "m-1", seq: 1, updatedAt: NOW.toISOString(), entity: PARENT },
  ] as never);
  const engine = new OhmailEngine({
    store,
    adapter: {
      sync: async () => ({
        changes: { creates: [], updates: [], moves: [], deletes: [] },
        cursor: "1",
        hasMore: false,
        serverTime: NOW.toISOString(),
      }),
      fetchBody: async () => null,
      withdrawSend: async () => ({ outcome: "withdrawn" }),
      mutate: async (m: EngineMutation, opts: { idempotencyKey: string }) => {
        const marker = readOwnerMarker().kind;
        await net.hold;
        if (net.offline || marker !== "account") {
          throw new MutationRejectedError("network failure", { code: "network", retryable: true });
        }
        if (m.kind === "mail_send" && !delivered.includes(opts.idempotencyKey)) {
          delivered.push(opts.idempotencyKey);
          markerAtDelivery.push(marker);
        }
        return { changes: [], seq: null };
      },
    } as never,
  });
  engine.restoreOutbox();
  return engine;
}

/**
 * The one send machine with its relay beside it, as the composer's mount stands them. `relay: false`: another tab's
 * machine, whose relay is that tab's own (the case stands it on the channel by hand).
 */
async function mount(engine: OhmailEngine, relay = true): Promise<() => MailSendApi> {
  let api!: MailSendApi;
  const Probe = (): React.ReactNode => {
    const t = useTranslations() as unknown as Translator;
    api = useMailSend(
      engine as never,
      null,
      (() => {}) as never,
      useSendText(t, (when: string) => scheduleLabel(when, new Date())),
      (() => {}) as never,
      (() => false) as never,
    );
    return relay ? h(SendWaitsRelay, { api }) : null;
  };
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      h(NextIntlClientProvider, {
        locale: "en",
        messages: en as unknown as AbstractIntlMessages,
        timeZone: "UTC",
        now: NOW,
        children: h(Probe),
      }),
    );
  });
  return () => api;
}

const stateOf = (api: () => MailSendApi): SendState => api().stateOf("m-1");

beforeEach(async () => {
  mockLogout.mockClear();
  doorAsked.length = 0;
  delivered.length = 0;
  markerAtDelivery.length = 0;
  net.offline = false;
  net.hold = null;
  localStorage.clear();
  // A signed-in jar this tab owns: the account's marker, its session family, the cookie lock, an empty mirror.
  document.cookie = `tf_owner=${ACCOUNT}; Path=/`;
  document.cookie = "tf_family=fixture-family; Path=/";
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: { request: async (_name: string, _opts: unknown, run: () => Promise<unknown>) => run() },
  });
  globalThis.fetch = vi.fn(() => new Promise<Response>(() => {})) as unknown as typeof globalThis.fetch;
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  const mirror = new IndexedDbMirrorStore({ owner: ACCOUNT });
  await mirror.load();
  mirror.close();
  (await import("../app/api-client")).bindApiOwner(ACCOUNT);
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "locks");
  document.cookie = "tf_owner=; Path=/; Max-Age=0";
  document.cookie = "tf_family=; Path=/; Max-Age=0";
  (await import("../app/api-client")).bindApiOwner(null);
});

describe("sign-out while a send waits", () => {
  it("a send inside its undo window goes before the sign-out: the server has it before the door is asked", async () => {
    const api = await mount(await world());
    await act(async () => {
      expect(api().send(REPLY as never, { undoMs: WINDOW_MS })).toBe(true);
    });
    await vi.waitFor(() => expect(stateOf(api).undoUntil).toBeDefined());
    expect(delivered).toEqual([]);
    expect(sendWaits()).toBe(true);

    const { signOut } = await import("../app/sign-out");
    let out!: SignOutResult;
    await act(async () => {
      out = await signOut(ACCOUNT);
    });
    // The letter reached the server while the session still stood, and only then was the door asked.
    expect(delivered).toHaveLength(1);
    expect(markerAtDelivery).toEqual(["account"]);
    expect(doorAsked).toEqual([1]);
    expect(out.serverRefused).toBeNull();
    expect(out.replaced).toBeUndefined();
    expect(readOwnerMarker().kind).not.toBe("account");
  });

  it("a new letter pressed before a reload, its window still running, goes before the sign-out too", async () => {
    const letter = { ...REPLY, inReplyTo: null, subject: "Glaze delivery" };
    const store = new MemoryMirrorStore();
    const before = await mount(await world(store));
    await act(async () => {
      expect(before().send(letter as never, { undoMs: WINDOW_MS })).toBe(true);
    });
    await vi.waitFor(() => expect(before().stateOf(COMPOSE_SEND_KEY).undoUntil).toBeDefined());
    await act(async () => root!.unmount());
    const api = await mount(await world(store));
    expect(api().waits()).toBe(true);
    await act(async () => tick(50));
    expect(delivered, "the window still runs").toEqual([]);

    let drained = false;
    await act(async () => {
      drained = await api().sendAllNow();
    });
    expect(delivered).toHaveLength(1);
    expect(drained).toBe(true);
  });

  it.each([
    ["ends with the press", WINDOW_MS],
    ["ended by itself a moment before", 1_000],
  ])("a letter whose window %s, an older one still on its way, goes before the sign-out too", async (_name, undoMs) => {
    const letter = { ...REPLY, inReplyTo: null, subject: "Kiln rent" };
    const store = new MemoryMirrorStore();
    net.offline = true;
    const before = await mount(await world(store));
    await act(async () => void before().send(REPLY as never));
    await vi.waitFor(() => expect(stateOf(before).phase).toBe("queued"));
    await act(async () => void before().send(letter as never, { undoMs }));
    await vi.waitFor(() => expect(before().stateOf(COMPOSE_SEND_KEY).undoUntil).toBeDefined());
    await act(async () => root!.unmount());
    const api = await mount(await world(store));
    let answer = (): void => {};
    net.offline = false;
    net.hold = new Promise((done) => (answer = done));
    await act(async () => {
      window.dispatchEvent(new Event("online"));
      await tick(20);
    });
    if (undoMs < WINDOW_MS) await act(async () => tick(undoMs));
    expect(delivered, "both are still on their way").toEqual([]);

    let drained: boolean | null = null;
    const all = api()
      .sendAllNow()
      .then((ok) => (drained = ok));
    await act(async () => tick(20));
    expect(drained, "nothing has reached the server yet").toBeNull();
    net.hold = null;
    answer();
    await act(async () => void (await all));
    expect(delivered).toHaveLength(2);
    expect(drained).toBe(true);
  });

  it("with no send waiting the press is pending at once, with nothing awaited before it", async () => {
    await mount(await world());
    expect(sendWaits()).toBe(false);
    const { signOut } = await import("../app/sign-out");
    const out = signOut(ACCOUNT);
    expect(readOwnerMarker().kind).toBe("signed-out");
    await act(async () => {
      await out;
    });
    expect(doorAsked).toEqual([0]);
  });

  it("a send inside its undo window in ANOTHER tab goes before the sign-out: that tab hands it over, then the door is asked", async () => {
    const { standForSends } = await import("../app/sends-elsewhere");
    const { thisTabName } = await import("../app/signed-out-signal");
    // The other tab: its own engine and send machine, standing on the account's channel as its mailbox stands it.
    const other = await mount(await world(), false);
    const told = new Set<(waits: boolean) => void>();
    const otherWaits = (): boolean => other().waits();
    const stopOther = standForSends(ACCOUNT, "other-tab", {
      waits: otherWaits,
      subscribe: (tell) => {
        told.add(tell);
        return () => told.delete(tell);
      },
      sendNow: async () => {
        let drained = false;
        await act(async () => {
          drained = await other().sendAllNow();
        });
        for (const tell of told) tell(otherWaits());
        return drained;
      },
    });
    // This tab: no send of its own, standing on the same channel.
    const stopHere = standForSends(ACCOUNT, thisTabName());
    try {
      await act(async () => {
        expect(other().send(REPLY as never, { undoMs: WINDOW_MS })).toBe(true);
      });
      await vi.waitFor(() => expect(other().stateOf("m-1").undoUntil).toBeDefined());
      for (const tell of told) tell(true);
      expect(sendWaits(), "this tab's own machine holds nothing").toBe(false);
      expect(delivered).toEqual([]);

      const { signOut } = await import("../app/sign-out");
      let out!: SignOutResult;
      await act(async () => {
        out = await signOut(ACCOUNT);
      });
      // The other tab's letter reached the server while the session still stood, and only then was the door asked.
      expect(delivered).toHaveLength(1);
      expect(markerAtDelivery).toEqual(["account"]);
      expect(doorAsked).toEqual([1]);
      expect(out.serverRefused).toBeNull();
      expect(readOwnerMarker().kind).not.toBe("account");
    } finally {
      stopHere();
      stopOther();
    }
  });

  it("a send that cannot go now keeps the session and the unsent letter", async () => {
    net.offline = true;
    const api = await mount(await world());
    await act(async () => {
      api().send(REPLY as never, { undoMs: WINDOW_MS });
    });
    await vi.waitFor(() => expect(stateOf(api).undoUntil).toBeDefined());

    const { signOut, signOutStayReason } = await import("../app/sign-out");
    await act(async () => {
      expect(signOutStayReason(await signOut(ACCOUNT))).toBe("sendWaiting");
    });
    expect(delivered).toEqual([]);
    expect(doorAsked).toEqual([]);
    expect(readOwnerMarker().kind).toBe("account");
    expect(stateOf(api).phase).toBe("queued");

    net.offline = false;
    await act(async () => {
      await signOut(ACCOUNT);
    });
    expect(delivered).toHaveLength(1);
    expect(doorAsked).toEqual([1]);
  });
});

/**
 * A `BroadcastChannel` whose delivery the case holds. A message reaches every other channel of its name open when it
 * was posted, as a task, as the browser delivers it; a message from a held sender waits until the case releases it.
 */
class HeldChannel {
  static readonly open = new Set<HeldChannel>();
  static readonly held = new Set<string>();
  static readonly waiting: (() => void)[] = [];
  static readonly posts: { name: string; data: unknown }[] = [];
  static release(): void {
    HeldChannel.held.clear();
    for (const go of HeldChannel.waiting.splice(0)) go();
  }
  onmessage: ((e: MessageEvent) => void) | null = null;
  private readonly listeners = new Set<(e: MessageEvent) => void>();
  constructor(readonly name: string) {
    HeldChannel.open.add(this);
  }
  postMessage(message: unknown): void {
    if (!HeldChannel.open.has(this)) throw new DOMException("closed", "InvalidStateError");
    const data: unknown = structuredClone(message);
    HeldChannel.posts.push({ name: this.name, data });
    const to = [...HeldChannel.open].filter((c) => c !== this && c.name === this.name);
    const go = (): void => {
      setTimeout(() => {
        for (const c of to) if (HeldChannel.open.has(c)) c.hear(data);
      }, 0);
    };
    const from = (data as { from?: unknown } | null)?.from;
    if (typeof from === "string" && HeldChannel.held.has(from)) HeldChannel.waiting.push(go);
    else go();
  }
  private hear(data: unknown): void {
    const e = { data } as MessageEvent;
    this.onmessage?.(e);
    for (const l of this.listeners) l(e);
  }
  addEventListener(type: string, l: (e: MessageEvent) => void): void {
    if (type === "message") this.listeners.add(l);
  }
  removeEventListener(type: string, l: (e: MessageEvent) => void): void {
    this.listeners.delete(l);
  }
  close(): void {
    HeldChannel.open.delete(this);
  }
}

/** Another tab of the account: its own send machine, standing on the account's channel as its mailbox stands it. */
async function standOther(other: () => MailSendApi): Promise<{ stop: () => void; tell: (waits: boolean) => void }> {
  const { standForSends } = await import("../app/sends-elsewhere");
  const told = new Set<(waits: boolean) => void>();
  const waits = (): boolean => other().waits();
  const stop = standForSends(ACCOUNT, "other-tab", {
    waits,
    subscribe: (tell) => {
      told.add(tell);
      return () => told.delete(tell);
    },
    sendNow: async () => {
      let drained = false;
      await act(async () => {
        drained = await other().sendAllNow();
      });
      for (const tell of told) tell(waits());
      return drained;
    },
  });
  return { stop, tell: (w) => told.forEach((tell) => tell(w)) };
}

const tick = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe("sign-out asks the account's other tabs, and does not trust what it heard before", () => {
  beforeEach(() => {
    HeldChannel.open.clear();
    HeldChannel.held.clear();
    HeldChannel.waiting.length = 0;
    HeldChannel.posts.length = 0;
    vi.stubGlobal("BroadcastChannel", HeldChannel);
  });

  it("another tab pressed Send and its word has not arrived when this tab signs out: the letter is not lost", async () => {
    const { standForSends } = await import("../app/sends-elsewhere");
    const { thisTabName } = await import("../app/signed-out-signal");
    const other = await mount(await world(), false);
    const b = await standOther(other);
    const stopHere = standForSends(ACCOUNT, thisTabName());
    try {
      HeldChannel.held.add("other-tab");
      await act(async () => {
        expect(other().send(REPLY as never, { undoMs: WINDOW_MS })).toBe(true);
      });
      await vi.waitFor(() => expect(other().stateOf("m-1").undoUntil).toBeDefined());
      // The other tab says its send waits; the word is still on its way when this tab presses Sign out.
      b.tell(true);
      expect(delivered).toEqual([]);

      const { signOut } = await import("../app/sign-out");
      let out!: SignOutResult;
      await act(async () => {
        const pressed = signOut(ACCOUNT);
        HeldChannel.release();
        out = await pressed;
      });
      expect(delivered).toHaveLength(1);
      expect(markerAtDelivery).toEqual(["account"]);
      expect(doorAsked).toEqual([1]);
      expect(out.serverRefused).toBeNull();
      expect(readOwnerMarker().kind).not.toBe("account");
    } finally {
      stopHere();
      b.stop();
    }
  });

  it("another tab presses Send while this tab's question is open: it sends at once, before the wipe", async () => {
    const { standForSends } = await import("../app/sends-elsewhere");
    const { thisTabName } = await import("../app/signed-out-signal");
    const other = await mount(await world(), false);
    const b = await standOther(other);
    const stopHere = standForSends(ACCOUNT, thisTabName());
    try {
      const { signOut } = await import("../app/sign-out");
      let out!: SignOutResult;
      const pressed = signOut(ACCOUNT);
      await tick(20);
      await act(async () => {
        expect(other().send(REPLY as never, { undoMs: WINDOW_MS })).toBe(true);
      });
      await vi.waitFor(() => expect(other().stateOf("m-1").undoUntil).toBeDefined());
      expect(readOwnerMarker().kind, "the question is still open").toBe("account");
      // Its word does not reach this tab before the wipe: the other tab sends on its own, having heard the question.
      HeldChannel.held.add("other-tab");
      b.tell(true);
      await act(async () => {
        out = await pressed;
      });
      HeldChannel.release();
      expect(delivered).toHaveLength(1);
      expect(markerAtDelivery).toEqual(["account"]);
      expect(doorAsked).toEqual([1]);
      expect(out.serverRefused).toBeNull();
      expect(readOwnerMarker().kind).not.toBe("account");
    } finally {
      stopHere();
      b.stop();
    }
  });

  it("with nothing waiting in any tab the sign-out goes on after the short wait, and no later", async () => {
    const { standForSends, SENDS_ELSEWHERE_ASK_MS } = await import("../app/sends-elsewhere");
    const { thisTabName } = await import("../app/signed-out-signal");
    const other = await mount(await world(), false);
    const b = await standOther(other);
    const stopHere = standForSends(ACCOUNT, thisTabName());
    try {
      const { signOut } = await import("../app/sign-out");
      const t0 = performance.now();
      const pressed = signOut(ACCOUNT);
      expect(readOwnerMarker().kind, "the question is open").toBe("account");
      await vi.waitFor(() => expect(readOwnerMarker().kind).not.toBe("account"), { timeout: 5000, interval: 5 });
      const took = performance.now() - t0;
      expect(took).toBeGreaterThanOrEqual(SENDS_ELSEWHERE_ASK_MS - 5);
      expect(took).toBeLessThan(SENDS_ELSEWHERE_ASK_MS + 300);
      await act(async () => {
        await pressed;
      });
      expect(doorAsked).toEqual([0]);
    } finally {
      stopHere();
      b.stop();
    }
  });

  it("stays signed in when a send in another tab has not answered by the deadline", async () => {
    const { SENDS_GO_FIRST_MS } = await import("@ohmail/app-logic/doors/app-update");
    const { standForSends } = await import("../app/sends-elsewhere");
    const { thisTabName } = await import("../app/signed-out-signal");
    const { signOut, signOutStayReason } = await import("../app/sign-out");
    await mount(await world());
    vi.useFakeTimers();
    const stopOther = standForSends(ACCOUNT, "waiting-tab", {
      waits: () => true,
      subscribe: () => () => undefined,
      sendNow: () => new Promise<boolean>(() => {}),
    });
    const stopHere = standForSends(ACCOUNT, thisTabName());
    try {
      const pressed = signOut(ACCOUNT);
      await vi.advanceTimersByTimeAsync(SENDS_GO_FIRST_MS);
      expect(doorAsked).toEqual([]);
      expect(signOutStayReason(await pressed)).toBe("sendWaiting");
      expect(readOwnerMarker().kind).toBe("account");
    } finally {
      stopHere();
      stopOther();
      vi.useRealTimers();
    }
  });

  it("a tab of another account is never asked, and its waiting send does not hold this sign-out", async () => {
    const { standForSends, SENDS_ELSEWHERE, SENDS_ELSEWHERE_ASK_MS } = await import("../app/sends-elsewhere");
    const { thisTabName } = await import("../app/signed-out-signal");
    await mount(await world());
    const sendNow = vi.fn(async () => true);
    const stopElsewhere = standForSends(OTHER_ACCOUNT, "other-account-tab", {
      waits: () => true,
      subscribe: () => () => undefined,
      sendNow,
    });
    const stopHere = standForSends(ACCOUNT, thisTabName());
    try {
      HeldChannel.posts.length = 0;
      const { signOut } = await import("../app/sign-out");
      const t0 = performance.now();
      await act(async () => {
        await signOut(ACCOUNT);
      });
      const took = performance.now() - t0;
      const on = (owner: string) => HeldChannel.posts.filter((p) => p.name === `${SENDS_ELSEWHERE}.${owner}`);
      // The question went to this account's tabs, and no word at all to the other account's.
      expect(on(ACCOUNT).map((p) => (p.data as { t: string }).t)).toContain("ask");
      expect(on(OTHER_ACCOUNT)).toEqual([]);
      expect(sendNow).not.toHaveBeenCalled();
      expect(took).toBeLessThan(SENDS_ELSEWHERE_ASK_MS + 300);
      expect(doorAsked).toEqual([0]);
    } finally {
      stopHere();
      stopElsewhere();
    }
  });
});

it("an error page leaves a queued letter on disk after the send relay unmounts", async () => {
  const store = new IndexedDbMirrorStore({ owner: ACCOUNT });
  const engine = await world(store);
  const machine = await mount(engine);
  await act(async () => {
    expect(machine().send(REPLY as never, { undoMs: WINDOW_MS })).toBe(true);
  });
  await vi.waitFor(() => expect(stateOf(machine).undoUntil).toBeDefined());
  expect(machine().waits()).toBe(true);
  expect(engine.read().list("outbox_entry")).toHaveLength(1);
  await act(async () => root!.unmount());
  root = null;
  store.close();

  const persisted = new IndexedDbMirrorStore({ owner: ACCOUNT });
  await persisted.load();
  expect(persisted.list("outbox_entry")).toHaveLength(1);
  persisted.close();

  const { signOutAndSettle, signOutStayReason } = await import("../app/sign-out");
  const outcome = await signOutAndSettle(ACCOUNT);
  const after = new IndexedDbMirrorStore({ owner: ACCOUNT });
  await after.load();
  const remaining = after.list("outbox_entry").length;
  after.close();
  expect({ left: doorAsked.length, stay: signOutStayReason(outcome), remaining, owner: readOwnerMarker().kind })
    .toEqual({ left: 0, stay: "sendWaiting", remaining: 1, owner: "account" });
});
