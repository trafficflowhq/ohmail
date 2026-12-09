/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { NoticeCaller, useNotices, type CalendarReads, type NoticeReads } from "@ohmail/app-logic/notices/use-notices";
import { MemoryMirrorStore, noticeChoicesOf } from "@ohmail/client-engine";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invitationReceiptsKey } from "../src/invitation-receipts.js";
import { forgetErasedWindowScopes, forgetWindowScopes } from "../src/window-sweep.js";
import { desktopEmitterFor } from "../src/notice-emitter.js";
import { newEventDraftKey } from "../../../packages/app/src/calendar/new-event-draft.js";
import { COMPOSE_DRAFT_PREFIX } from "@ohmail/app-logic/writing/compose";
import { SEND_LOCKS_PREFIX } from "@ohmail/app-logic/writing/send-lock";

const NOW = Date.UTC(2026, 10, 16, 8);
const ACCOUNT = "calendar-account";
const DAY_MS = 86_400_000;

function desktop() {
  let open: string[] = [];
  let nowMs = NOW;
  const ends = new Map<string, number>();
  let hasClock = true;
  let accepts = true;
  let accepted = 0;
  let acceptInFlight: (() => void) | undefined;
  let hold = false;
  const invoke = vi.fn(async (command: string) => {
    if (command !== "notify") return;
    if (!accepts) throw new Error("The native notification bridge refused the request.");
    if (hold) await new Promise<void>((resolve) => { acceptInFlight = resolve; });
    accepted++;
  });
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke, transformCallback: () => 1 });
  const reader = new MemoryMirrorStore();
  const readsFor = (scope: string): NoticeReads => {
    const calendar: CalendarReads = {
      liveScope: () => scope,
      changes: () => ({
        sample: {
          invitations: new Set(open),
          standing: new Map(open.map((id) => [id, { startMs: NOW, status: "confirmed" }])),
          answers: new Map(),
          found: new Set(),
        },
        look: {
          event: (id) => ({ noticed: { id, title: "Meeting", private: true, heldBack: false }, allDay: false }),
          invitationEndMs: (id: string) => ends.get(id) ?? null,
          clock: () => (hasClock ? { hour: 8, minute: 0, day: "today" } : null),
          found: () => null,
        },
      }),
      ahead: () => null,
      clock: () => null,
    };
    return {
      calendar,
      choices: () => noticeChoicesOf(null, null, { ohcalPhone: false }),
      permission: () => "granted",
      devices: () => null,
      atDevices: () => null,
      told: { read: () => null, write: () => {} },
    };
  };
  const start = (scope = ACCOUNT, makeEmitter = desktopEmitterFor) => {
    const caller = new NoticeCaller(makeEmitter({ document: 2, session: 3 }), readsFor(scope));
    return {
      end: () => caller.end(),
      async settle(...invitations: string[]) {
        open = invitations;
        caller.settle(scope, reader, nowMs);
        // Let the bridge's promise and the caller's receipt handler settle.
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      },
    };
  };
  return {
    start,
    advance: (ms: number) => { nowMs += ms; },
    ends,
    mount() {
      const emitter = desktopEmitterFor({ document: 2, session: 3 });
      const reads = readsFor(ACCOUNT);
      const view = renderHook(
        (version) => useNotices({ reader, version, settled: true, scope: ACCOUNT, emitter, reads }),
        { initialProps: 0 },
      );
      let version = 0;
      return (...ids: string[]) => {
        open = ids;
        view.rerender(++version);
      };
    },
    async restart() {
      vi.resetModules();
      return start(ACCOUNT, (await import("../src/notice-emitter.js")).desktopEmitterFor);
    },
    restoreBridge: () => vi.stubGlobal("__TAURI_INTERNALS__", { invoke, transformCallback: () => 1 }),
    accepted: () => accepted,
    attempts: () => invoke.mock.calls.filter(([command]) => command === "notify").length,
    bridge: (ready: boolean) => { accepts = ready; },
    clock: (ready: boolean) => { hasClock = ready; },
    hold: () => { hold = true; },
    finish: () => { hold = false; acceptInFlight?.(); },
  };
}

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("desktop invitation receipts", () => {
  it("posts an invitation that arrived while closed without replaying one already posted", async () => {
    const app = desktop();
    const first = app.start();
    await first.settle();
    await first.settle("posted");
    expect(app.accepted()).toBe(1);
    first.end();

    const restarted = await app.restart();
    await restarted.settle("posted", "while-closed");
    expect(app.accepted()).toBe(2);
    await restarted.settle("posted", "while-closed");
    expect(app.accepted()).toBe(2);
  });

  it("does not replay a posted invitation when the restarted copy first appears empty", async () => {
    const app = desktop();
    const first = app.start();
    await first.settle();
    await first.settle("posted");
    expect(app.accepted()).toBe(1);
    first.end();

    const restarted = await app.restart();
    await restarted.settle();
    await restarted.settle("posted");
    expect(app.accepted()).toBe(1);

    const other = app.start("another-account");
    await other.settle();
    await other.settle("posted");
    expect(app.accepted()).toBe(2);
  });

  it("posts a pending invitation when the calendar can tell its time", async () => {
    const app = desktop();
    const window = app.start();
    await window.settle();
    app.clock(false);
    await window.settle("waiting-for-clock");
    expect(app.attempts()).toBe(0);

    app.clock(true);
    await window.settle("waiting-for-clock");
    await window.settle("waiting-for-clock");
    expect(app.accepted()).toBe(1);
    expect(app.attempts()).toBe(1);
  });

  it("retries a refused post and reserves the invitation while the bridge answers", async () => {
    const app = desktop();
    const window = app.start();
    await window.settle();
    app.bridge(false);
    await window.settle("waiting-for-bridge");
    expect(app.attempts()).toBe(1);
    expect(app.accepted()).toBe(0);

    app.bridge(true);
    app.advance(8_000);
    app.hold();
    await window.settle("waiting-for-bridge");
    await window.settle("waiting-for-bridge");
    expect(app.attempts()).toBe(2);
    expect(app.accepted()).toBe(0);

    app.finish();
    await window.settle("waiting-for-bridge");
    expect(app.attempts()).toBe(2);
    expect(app.accepted()).toBe(1);
    window.end();
    const restarted = await app.restart();
    await restarted.settle("waiting-for-bridge");
    expect(app.attempts()).toBe(2);
  });

  it("retries after the bridge returns even without another mirror update", async () => {
    vi.useFakeTimers({ now: NOW });
    const app = desktop();
    const arrive = app.mount();
    vi.stubGlobal("__TAURI_INTERNALS__", undefined);
    arrive("waiting-for-native-bridge");
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(app.accepted()).toBe(0);

    app.restoreBridge();
    await act(() => vi.advanceTimersByTimeAsync(16_000));
    expect(app.accepted()).toBe(1);
    expect(app.attempts()).toBe(1);
  });

  it("keeps a temporarily absent receipt across other arrivals and a restart", async () => {
    const app = desktop();
    const window = app.start();
    await window.settle();
    await window.settle("temporarily-absent");
    const arrivals = Array.from({ length: 270 }, (_, i) => `invitation-${i}`);
    for (const id of arrivals) await window.settle(id);
    expect(app.accepted()).toBe(271);
    window.end();

    const restarted = await app.restart();
    await restarted.settle();
    await restarted.settle("temporarily-absent");
    expect(app.accepted()).toBe(271);
    await restarted.settle(arrivals[269]!);
    expect(app.accepted()).toBe(271);
  });

  it("expires absent receipts only after a known end or a month away, even across a restart", async () => {
    const app = desktop();
    app.ends.set("with-end", NOW + DAY_MS);
    const window = app.start();
    await window.settle();
    await window.settle("with-end", "without-end", "seen-again", "still-open");
    expect(app.accepted()).toBe(4);
    window.end();

    app.advance(2 * DAY_MS);
    const restarted = await app.restart();
    await restarted.settle("still-open", "seen-again");
    const key = invitationReceiptsKey(ACCOUNT);
    expect(localStorage.getItem(key + "with-end")).toBeNull();
    expect(localStorage.getItem(key + "without-end")).not.toBeNull();

    app.advance(29 * DAY_MS);
    await restarted.settle("still-open");
    expect(localStorage.getItem(key + "without-end")).toBeNull();
    expect(localStorage.getItem(key + "seen-again")).not.toBeNull();
    expect(localStorage.getItem(key + "still-open")).not.toBeNull();
    app.advance(2 * DAY_MS);
    await restarted.settle("still-open");
    expect(localStorage.getItem(key + "seen-again")).toBeNull();
    expect(app.accepted()).toBe(4);
  });

  it.each([
    ["sign-out", forgetWindowScopes],
    ["account erasure", forgetErasedWindowScopes],
  ] as const)("clears a memory-only receipt at %s", async (label, sweep) => {
    const scope = `${ACCOUNT}-${label.replace(" ", "-")}`;
    const setItem = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
      if (key.startsWith(invitationReceiptsKey(scope))) throw new Error("The storage write was refused.");
      setItem.call(this, key, value);
    });
    const app = desktop();
    const window = app.start(scope);
    await window.settle();
    await window.settle("posted");
    expect(app.accepted()).toBe(1);
    window.end();

    const other = app.start(`other-${scope}`);
    await other.settle();
    await other.settle("posted");
    expect(app.accepted()).toBe(2);

    expect(sweep([scope])?.survivors).toEqual([]);
    const next = app.start(scope);
    await next.settle();
    await next.settle("posted");
    expect(app.accepted()).toBe(3);

    await other.settle("posted");
    expect(app.accepted()).toBe(3);
  });

  it("does not reuse receipts left behind by a refused storage removal", async () => {
    const scope = "scope-with-blocked-removal";
    const app = desktop();
    const window = app.start(scope);
    await window.settle();
    await window.settle("posted");
    expect(app.accepted()).toBe(1);

    const removeItem = Storage.prototype.removeItem;
    const prefix = invitationReceiptsKey(scope);
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(function (this: Storage, key) {
      if (key.startsWith(prefix)) throw new Error("The storage removal was refused.");
      removeItem.call(this, key);
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(forgetWindowScopes([scope])?.survivors).toContain(prefix);
    window.end();

    const next = app.start(scope);
    await next.settle();
    await next.settle("posted");
    expect(app.accepted()).toBe(2);
  });

  it("honors the retry interval during repeated mirror updates", async () => {
    vi.useFakeTimers({ now: NOW });
    const app = desktop();
    const publish = app.mount();
    app.bridge(false);
    publish("waiting");
    await act(() => vi.advanceTimersByTimeAsync(1));
    for (let i = 0; i < 15; i++) {
      publish("waiting");
      await act(() => vi.advanceTimersByTimeAsync(1));
    }
    expect(app.attempts()).toBe(1);
    expect(app.accepted()).toBe(0);

    app.bridge(true);
    await act(() => vi.advanceTimersByTimeAsync(8_000 - 16));
    expect(app.attempts()).toBe(2);
    expect(app.accepted()).toBe(1);
    publish("waiting");
    await act(() => vi.advanceTimersByTimeAsync(8_000));
    expect(app.attempts()).toBe(2);
  });
});

it("clears this mailbox's calendar drafts at sign-out", () => {
  const scope = "calendar-mailbox";
  const other = "calendar-mailbox-extra";
  const own = [newEventDraftKey(scope), newEventDraftKey(scope, "source-letter")];
  const others = [newEventDraftKey(other), newEventDraftKey(other, "source-letter")];
  try {
    for (const key of [...own, ...others]) localStorage.setItem(key, "Calendar draft");
    expect(forgetWindowScopes([scope])?.survivors).toEqual([]);
    for (const key of own) expect(localStorage.getItem(key)).toBeNull();
    for (const key of others) expect(localStorage.getItem(key)).toBe("Calendar draft");
  } finally {
    for (const key of [...own, ...others]) localStorage.removeItem(key);
  }
});

it("clears this mailbox's closed compose handoffs and retains delivery locks at sign-out", () => {
  const scope = "compose-mailbox";
  const other = `${scope}.other`;
  const active = `${COMPOSE_DRAFT_PREFIX}${scope}.window`;
  const handoff = `${COMPOSE_DRAFT_PREFIX}${scope}:handoff:window`;
  const removed = [active, handoff, `${handoff}:previous`];
  const retained = [`${COMPOSE_DRAFT_PREFIX}${other}:handoff:window`, `${SEND_LOCKS_PREFIX}${scope}`];
  try {
    for (const key of [...removed, ...retained]) localStorage.setItem(key, "Held words");
    expect(forgetWindowScopes([scope])?.survivors).toEqual([]);
    for (const key of removed) expect(localStorage.getItem(key)).toBeNull();
    for (const key of retained) expect(localStorage.getItem(key)).toBe("Held words");
  } finally {
    for (const key of [...removed, ...retained]) localStorage.removeItem(key);
  }
});

it("erases Calendar drafts by their mailbox even when another letter has the erased mailbox's id", () => {
  const scope = "calendar-erased";
  const other = `${scope}.other`;
  const legacy = (owner: string, id: string) => `${newEventDraftKey(owner)}:letter:${id}`;
  const removed = [newEventDraftKey(scope), newEventDraftKey(scope, "source"), legacy(scope, "older")];
  const retained = [newEventDraftKey(other), newEventDraftKey(other, scope), legacy(other, scope)];
  try {
    for (const key of [...removed, ...retained]) localStorage.setItem(key, "Held event");
    expect(forgetErasedWindowScopes([scope])?.survivors).toEqual([]);
    for (const key of removed) expect(localStorage.getItem(key)).toBeNull();
    for (const key of retained) expect(localStorage.getItem(key)).toBe("Held event");
  } finally {
    for (const key of [...removed, ...retained]) localStorage.removeItem(key);
  }
});
