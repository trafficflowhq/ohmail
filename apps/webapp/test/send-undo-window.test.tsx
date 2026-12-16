/** @vitest-environment jsdom */
/**
 * UNDO SEND, in the send machine every surface presses through: a send pressed with the undo window says it waits
 * (`undoUntil`), nothing is handed to the server inside the window, Undo ends the lane with nothing sent, and the
 * window's end, or the page being left, sends once. The machine's timer and the engine's window run on two clocks:
 * the cases at the end drive one against the other, where an Undo must never be said over a message that went.
 */
import type { EngineMutation } from "@ohmail/wire";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { NextIntlClientProvider, useTranslations, type AbstractIntlMessages } from "next-intl";
import {
  MemoryMirrorStore,
  MutationRejectedError,
  OhmailEngine,
  OUTBOX_WITHDRAWN_CODE,
} from "@ohmail/client-engine";
import { scheduleLabel } from "@ohmail/app-logic/text/format";
import type { Translator } from "@ohmail/app-logic/text/translator";
import { useSendText } from "@ohmail/app-logic/writing/mail-send-text";
import { UNDO_SEND_MS, type SendState } from "@ohmail/app-logic/writing/mail-send";
import { SEND_ASKS_AFTER_MS } from "@ohmail/client-engine";
import en from "../messages/en.json";

(globalThis as unknown as { React: unknown }).React = React;
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = React.createElement;
const act = (React as unknown as { act: (cb: () => Promise<void> | void) => Promise<void> }).act;
const NOW = new Date("2026-12-02T09:00:00.000Z");
let root: Root | null = null;

const PARENT = {
  id: "m-1",
  accountId: "acct-1",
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
const replyTo = (lane: string) => ({
  kind: "mail_send",
  inReplyTo: lane,
  body: "Thursday before noon is good.",
  subject: "Re: Glaze delivery",
  to: [{ name: null, address: "giulia@fake.test" }],
  mailboxId: "mb",
});

interface Api {
  /** Presses Send on the reply to `lane`'s letter (the first letter where none is named). */
  send: (undoMs?: number, lane?: string) => boolean;
  undo: (lane?: string) => Promise<string>;
  /** Edit on a message that waits: its words go back to their editor. */
  takeBack: (lane?: string) => Promise<string>;
  /** What the surface showing the send calls as the page is left. */
  leave: (lane?: string) => void;
  state: (lane?: string) => SendState;
  /** Send, said to a send that asked first. */
  sendAsked: (key: string) => Promise<boolean>;
  /** Edit or Discard on a send that asked first: taken back, its words to go back to an editor. */
  takeBackKey: (key: string) => Promise<string>;
  /** What the sidebar's foot and the notices say is on its way, by state. */
  onTheLine: () => string[];
}

/**
 * The server: what it was handed, by key. `clock`: the engine's own clock, where a case runs it apart from the
 * machine's timers; `held`: the letters whose reply the server does not answer until the case lets it; `disk`: the
 * store an earlier session of the app left, for its next start.
 */
async function world(clock?: { now: number }, held?: Map<string, () => void>, disk?: MemoryMirrorStore) {
  const store = disk ?? new MemoryMirrorStore();
  if (disk === undefined) await store.load();
  if (disk === undefined)
    await store.applyChanges(
      ["m-1", "m-2"].map((id, at) => ({
        type: "message",
        op: "create",
        id,
        seq: at + 1,
        updatedAt: NOW.toISOString(),
        entity: { ...PARENT, id, messageIdHeader: `<${id}@fake.test>` },
      })) as never,
    );
  const delivered: string[] = [];
  const submissions: string[] = [];
  const withdrawAsked: string[] = [];
  const refused = new Set<string>();
  const engine = new OhmailEngine({
    store,
    now: () => new Date(clock ? clock.now : Date.now()),
    adapter: {
      sync: async () => ({
        changes: { creates: [], updates: [], moves: [], deletes: [] },
        cursor: "1",
        hasMore: false,
        serverTime: NOW.toISOString(),
      }),
      fetchBody: async () => null,
      mutate: async (m: EngineMutation, opts: { idempotencyKey: string }) => {
        if (m.kind === "mail_send") submissions.push(opts.idempotencyKey);
        const letter = m.kind === "mail_send" ? (m.inReplyTo ?? "") : "";
        if (held?.has(letter)) {
          await new Promise<void>((answer) => {
            held.set(letter, answer);
          });
        }
        // A key a Cancel was answered withdrawn for stays refused: nothing is sent under it later.
        if (m.kind === "mail_send" && refused.has(opts.idempotencyKey)) {
          throw new MutationRejectedError("This send was cancelled before it left.", {
            status: 409,
            code: OUTBOX_WITHDRAWN_CODE,
            retryable: false,
          });
        }
        if (m.kind === "mail_send" && !delivered.includes(opts.idempotencyKey))
          delivered.push(opts.idempotencyKey);
        return { changes: [], seq: null };
      },
      withdrawSend: async (key: string) => {
        withdrawAsked.push(key);
        if (delivered.includes(key)) return { outcome: "already_sent" };
        refused.add(key);
        return { outcome: "withdrawn" };
      },
    } as never,
  });
  // As in the running app: the engine has read its outbox, so it can say which send keys are settled.
  engine.restoreOutbox();
  return { engine, delivered, withdrawAsked, store, submissions };
}

async function mount(engine: OhmailEngine, doc?: Document): Promise<() => Api> {
  const { useMailSend } = await import("@ohmail/app-logic/writing/mail-send");
  let api!: Api;
  const Probe = (): null => {
    const t = useTranslations() as unknown as Translator;
    const mail = useMailSend(
      engine as never,
      null,
      (() => {}) as never,
      useSendText(t, (when: string) => scheduleLabel(when, new Date())),
      (() => {}) as never,
      (() => false) as never,
    );
    api = {
      send: (undoMs, lane = "m-1") =>
        mail.send(
          replyTo(lane) as never,
          undoMs === undefined ? undefined : { undoMs, undoAfterPaint: !!doc },
        ),
      undo: (lane = "m-1") => mail.undo(lane),
      takeBack: (lane = "m-1") => mail.takeBack(lane),
      leave: (lane = "m-1") => mail.sendNow(lane),
      state: (lane = "m-1") => mail.stateOf(lane),
      sendAsked: (key) => mail.sendAsked(key),
      takeBackKey: (key) => mail.withdrawKey(key, true),
      onTheLine: () => mail.line().map((item) => item.state),
    };
    const { undoMounted } = mail.stateOf("m-1");
    React.useLayoutEffect(() => {
      if (doc) undoMounted?.(doc);
    }, [undoMounted]);
    return null;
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

const pass = async (ms: number): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  window.localStorage.clear();
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.useRealTimers();
});

describe("paint and expiry of queued sends", () => {
  async function queued() {
    const frames: FrameRequestCallback[] = [];
    const doc = Object.assign(new EventTarget(), {
      hidden: false,
      defaultView: {
        requestAnimationFrame: (fn: FrameRequestCallback) => frames.push(fn),
        // Keep callbacks available to simulate a frame already dispatched.
        cancelAnimationFrame: () => {},
      },
    }) as unknown as Document;
    const w = await world();
    const api = await mount(w.engine, doc);
    await act(async () => {
      expect(api().send(UNDO_SEND_MS)).toBe(true);
    });
    await pass(20);
    expect(api().state().undoBeforePaintMs).toBe(UNDO_SEND_MS);
    const frame = () =>
      act(async () => {
        frames.shift()!(performance.now());
      });
    return { ...w, api, frame, doc };
  }

  it.each(["silent", "first only", "late second"])(
    "releases a visible send once with frames %s",
    async (mode) => {
      const { api, frame, delivered, engine, submissions } = await queued();
      if (mode !== "silent") await frame();
      await pass(9_100);
      expect(api().state().undoBeforePaintMs).toBeUndefined();
      const deadline = api().state().undoUntil!;
      expect(deadline - Date.now()).toBeGreaterThanOrEqual(UNDO_SEND_MS - 20);
      expect(deadline - Date.now()).toBeLessThanOrEqual(UNDO_SEND_MS);
      await pass(deadline - Date.now() - 1);
      if (mode === "late second") await frame();
      expect(delivered).toHaveLength(0);
      await pass(1);
      expect(delivered).toHaveLength(1);
      await pass(601_000);
      await engine.flushPending();
      expect(engine.waitingSends()).toHaveLength(0);
      expect(submissions).toHaveLength(1);
    },
  );

  it("keeps five seconds after a slow paint even when the fallback would fire", async () => {
    const { api, frame, delivered, engine } = await queued();
    await pass(9_000);
    await frame();
    await pass(16);
    await frame();
    await pass(UNDO_SEND_MS - 1);
    await act(async () => {
      expect(await api().undo()).toBe("close");
    });
    await pass(15_000);
    await engine.flushPending();
    expect(engine.waitingSends()).toHaveLength(0);
    expect(delivered).toHaveLength(0);
  });

  it.each(["withdraw", "leave", "hide"])("ignores late frames after %s", async (action) => {
    const { api, frame, doc, submissions, engine } = await queued();
    await frame();
    await act(async () => {
      if (action === "withdraw") expect(await api().undo()).toBe("close");
      else if (action === "leave") api().leave();
      else doc.dispatchEvent(new Event("visibilitychange"));
    });
    await pass(4_999);
    await frame();
    await pass(1);
    const expected = action === "withdraw" ? 0 : 1;
    expect(submissions).toHaveLength(expected);
    await pass(15_000);
    await engine.flushPending();
    expect(engine.waitingSends()).toHaveLength(0);
    expect(submissions).toHaveLength(expected);
  });

  it("rejects a press after expiry while the timer callback is delayed", async () => {
    const { api, frame, submissions } = await queued();
    await frame();
    const schedule = globalThis.setTimeout;
    const timer = vi
      .spyOn(globalThis, "setTimeout")
      .mockImplementation(((fn: () => void, ms?: number, ...args: unknown[]) =>
        schedule(fn, ms === UNDO_SEND_MS ? 6_000 : ms, ...args)) as typeof setTimeout);
    try {
      await frame();
    } finally {
      timer.mockRestore();
    }
    await pass(5_200);
    expect(Date.now() - api().state().undoUntil!).toBe(200);
    await act(async () => {
      expect(await api().undo()).toBe("already_sent");
    });
    await pass(2_000);
    expect(submissions).toHaveLength(1);
  });
});

describe("undo send in the send machine", () => {
  it("a pressed send waits out its window on the lane, then goes once and is said sent", async () => {
    const w = await world();
    const api = await mount(w.engine);
    await act(async () => {
      expect(api().send(UNDO_SEND_MS)).toBe(true);
    });
    await pass(50);
    expect(api().state().phase).toBe("queued");
    expect(api().state().undoUntil).toBe(NOW.getTime() + UNDO_SEND_MS);

    await pass(UNDO_SEND_MS - 200);
    expect(w.delivered).toEqual([]);
    expect(api().state().undoUntil).toBeDefined();

    await pass(400);
    expect(w.delivered).toHaveLength(1);
    expect(api().state().phase).toBe("sent");
    await pass(60_000);
    expect(w.delivered).toHaveLength(1);
  });

  it("Undo inside the window frees the lane with nothing sent, and nothing goes later", async () => {
    const w = await world();
    const api = await mount(w.engine);
    await act(async () => {
      api().send(UNDO_SEND_MS);
    });
    await pass(2_000);
    let said = "";
    await act(async () => {
      said = await api().undo();
    });
    expect(said).toBe("close");
    expect(api().state().phase).toBe("idle");
    // The Undo is answered before any server is: the key is then refused there, once, in the background.
    await pass(0);
    expect(w.withdrawAsked).toHaveLength(1);

    await pass(60_000);
    expect(w.delivered).toEqual([]);
    expect(w.withdrawAsked).toHaveLength(1);
  });

  it("Undo pressed twice at once is one Undo: both presses hear that the send was taken back", async () => {
    const w = await world();
    const api = await mount(w.engine);
    await act(async () => {
      api().send(UNDO_SEND_MS);
    });
    await pass(1_000);
    let said: string[] = [];
    await act(async () => {
      said = await Promise.all([api().undo(), api().undo()]);
    });
    expect(said).toEqual(["close", "close"]);
    expect(api().state().phase).toBe("idle");
    await pass(60_000);
    expect(w.delivered).toEqual([]);
  });

  it("Send, Undo, Send: the second press goes once and the first never does", async () => {
    const w = await world();
    const api = await mount(w.engine);
    await act(async () => {
      api().send(UNDO_SEND_MS);
    });
    await pass(300);
    await act(async () => {
      expect(await api().undo()).toBe("close");
    });
    await act(async () => {
      expect(api().send(UNDO_SEND_MS)).toBe(true);
    });
    await pass(300);
    expect(api().state().undoUntil).toBeDefined();
    expect(w.delivered).toEqual([]);

    await pass(UNDO_SEND_MS + 500);
    expect(w.delivered).toHaveLength(1);
    await pass(60_000);
    expect(w.delivered).toHaveLength(1);
    // The second press went under a key of its own: the first one's is refused at the server.
    expect(w.withdrawAsked).toHaveLength(1);
    expect(w.delivered).not.toContain(w.withdrawAsked[0]);
  });

  it("Undo after the window takes nothing back: the message went, once", async () => {
    const w = await world();
    const api = await mount(w.engine);
    await act(async () => {
      api().send(UNDO_SEND_MS);
    });
    await pass(UNDO_SEND_MS + 300);
    let said = "";
    await act(async () => {
      said = await api().undo();
    });
    expect(said).toBe("already_sent");
    expect(w.delivered).toHaveLength(1);
  });

  it("leaving the page inside the window sends at once, and only once", async () => {
    const w = await world();
    const api = await mount(w.engine);
    await act(async () => {
      api().send(UNDO_SEND_MS);
    });
    await pass(1_000);
    expect(w.delivered).toEqual([]);
    await act(async () => {
      api().leave();
    });
    await pass(100);
    expect(w.delivered).toHaveLength(1);
    await pass(UNDO_SEND_MS + 60_000);
    expect(w.delivered).toHaveLength(1);
  });

  it("Edit inside the window stops its timer: the next press on the lane keeps its whole window", async () => {
    const w = await world();
    const api = await mount(w.engine);
    await act(async () => {
      api().send(UNDO_SEND_MS);
    });
    await pass(3_000);
    await act(async () => {
      expect(await api().takeBack()).toBe("close");
    });
    await act(async () => {
      expect(api().send(UNDO_SEND_MS)).toBe(true);
    });
    await pass(50);
    const second = api().state().undoUntil;
    expect(second).toBe(NOW.getTime() + 3_000 + UNDO_SEND_MS);

    // The first press's window would have ended here. The second is still held, with Undo offered.
    await pass(2_500);
    expect(api().state().phase).toBe("queued");
    expect(api().state().undoUntil).toBe(second);
    expect(w.delivered).toEqual([]);

    await pass(3_000);
    expect(w.delivered).toHaveLength(1);
    expect(api().state().phase).toBe("sent");
  });

  it("a press without the window goes at once, as before", async () => {
    const w = await world();
    const api = await mount(w.engine);
    await act(async () => {
      api().send();
    });
    await pass(50);
    expect(w.delivered).toHaveLength(1);
    expect(api().state().undoUntil).toBeUndefined();
  });
});

describe("the machine's timer against the engine's clock", () => {
  it("the engine's clock running behind does not hold the send: the machine's timer ends the window", async () => {
    const clock = { now: NOW.getTime() };
    const w = await world(clock);
    const api = await mount(w.engine);
    await act(async () => {
      api().send(UNDO_SEND_MS);
    });
    await pass(UNDO_SEND_MS - 100);
    expect(w.delivered).toEqual([]);
    // The engine's clock has not moved at all.
    await pass(300);
    expect(w.delivered).toHaveLength(1);
    expect(api().state().phase).toBe("sent");
  });

  it("the engine's window over while Undo is still shown: the send has not left, and Undo takes it back", async () => {
    const clock = { now: NOW.getTime() };
    const w = await world(clock);
    const api = await mount(w.engine);
    await act(async () => {
      api().send(UNDO_SEND_MS);
    });
    await pass(1_000);
    clock.now = NOW.getTime() + UNDO_SEND_MS + 2_000;
    let said = "";
    await act(async () => {
      said = await api().undo();
    });
    expect(said).toBe("close");
    await pass(60_000);
    expect(w.delivered).toEqual([]);
  });

  it("Undo over a send that went while its answer is still on its way says already sent, and the message stays sent", async () => {
    const clock = { now: NOW.getTime() };
    const held = new Map<string, () => void>([["m-2", () => undefined]]);
    const w = await world(clock, held);
    const api = await mount(w.engine);
    await act(async () => {
      api().send(UNDO_SEND_MS, "m-1");
    });
    await pass(100);
    clock.now = NOW.getTime() + 100;
    await act(async () => {
      api().send(UNDO_SEND_MS, "m-2");
    });
    await pass(100);
    expect(api().state("m-1").undoUntil).toBeDefined();

    /* The engine's clock is ahead of the machine's timer (a busy page, a throttled tab): by the engine the first
       send's window is over, while its Undo is still shown. Leaving the second letter's page sends that one now, and
       the same flush lifts the first: it is delivered and confirmed, and its answer waits for the flush to finish
       with the second, which the server has not answered yet. */
    clock.now = NOW.getTime() + UNDO_SEND_MS + 1_000;
    await act(async () => {
      api().leave("m-2");
    });
    await pass(100);
    expect(w.delivered).toHaveLength(1);
    expect(api().state("m-1").undoUntil).toBeDefined();

    let said = "";
    await act(async () => {
      said = await api().undo("m-1");
    });
    expect(said).toBe("already_sent");
    // Nothing was taken back and nothing reopened: the lane is still its send's, and Undo is no longer offered.
    expect(api().state("m-1").phase).toBe("sending");
    expect(api().state("m-1").undoUntil).toBeUndefined();
    expect(w.withdrawAsked).toEqual([]);

    // The server answers the second letter; the flush finishes, and the first one's answer says it was sent.
    await act(async () => {
      held.get("m-2")!();
      held.delete("m-2");
    });
    await pass(200);
    expect(api().state("m-1").phase).toBe("sent");
    expect(api().state("m-2").phase).toBe("sent");
    await pass(60_000);
    expect(w.delivered).toHaveLength(2);
  });
});

describe("a send left inside its window, at a later start", () => {
  /** A reply is pressed, and the app is closed one second into its window. The disk it leaves, and the send's key. */
  async function leftInsideItsWindow() {
    const first = await world();
    const api = await mount(first.engine);
    await act(async () => {
      api().send(UNDO_SEND_MS);
    });
    await pass(1_000);
    const [left] = first.engine.waitingSends();
    await act(async () => root!.unmount());
    root = null;
    expect(first.delivered).toEqual([]);
    return { disk: first.store, key: left!.key };
  }
  const asking = (engine: OhmailEngine): string[] =>
    engine
      .waitingSends()
      .filter((w) => w.asks === true)
      .map((w) => w.key);

  it("opened again within minutes, it goes at once and once, as before", async () => {
    const { disk, key } = await leftInsideItsWindow();
    vi.setSystemTime(new Date(NOW.getTime() + SEND_ASKS_AFTER_MS - 1_000));
    const next = await world(undefined, undefined, disk);
    await mount(next.engine);
    await act(async () => {
      await next.engine.syncOnce();
    });
    await pass(60_000);
    expect(next.delivered).toEqual([key]);
    expect(asking(next.engine)).toEqual([]);
  });

  it("opened again much later, nothing goes by itself: the send asks, and Send sends it once", async () => {
    const { disk, key } = await leftInsideItsWindow();
    vi.setSystemTime(new Date(NOW.getTime() + SEND_ASKS_AFTER_MS + 60_000));
    const next = await world(undefined, undefined, disk);
    const api = await mount(next.engine);
    await act(async () => {
      await next.engine.syncOnce();
    });
    await pass(5 * 60_000);
    expect(next.delivered).toEqual([]);
    expect(asking(next.engine)).toEqual([key]);
    // It is not said to be on its way: nothing stands on the send line, so it holds no restart either.
    expect(api().onTheLine()).toEqual([]);

    let went = false;
    await act(async () => {
      went = await api().sendAsked(key);
    });
    await pass(1_000);
    expect(went).toBe(true);
    expect(next.delivered).toEqual([key]);
    expect(asking(next.engine)).toEqual([]);
    await pass(5 * 60_000);
    expect(next.delivered).toEqual([key]);
    expect(await api().sendAsked(key)).toBe(false);
  });

  it("opened again much later and taken back (Edit, Discard), it is never sent and its key is refused", async () => {
    const { disk, key } = await leftInsideItsWindow();
    vi.setSystemTime(new Date(NOW.getTime() + 26 * 60 * 60 * 1000));
    const next = await world(undefined, undefined, disk);
    const api = await mount(next.engine);
    await act(async () => {
      await next.engine.syncOnce();
    });
    expect(asking(next.engine)).toEqual([key]);

    let said = "";
    await act(async () => {
      said = await api().takeBackKey(key);
    });
    expect(said).toBe("close");
    expect(asking(next.engine)).toEqual([]);
    // The lane is free again: its words are the person's to send as a new message, under a new key.
    expect(api().state().phase).toBe("idle");
    await pass(5 * 60_000);
    expect(next.delivered).toEqual([]);
    expect(next.withdrawAsked).toEqual([key]);
  });
});
