/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { NextIntlClientProvider } from "next-intl";
import messages from "../messages/en.json";

/**
 * ONE FAILED READ IS NO ERROR. A single failed mailbox read says nothing yet — the rail keeps the
 * last thing it knew and stays silent, the way the sync beside it does — until `SYNC_FAILURE_STREAK`
 * reads in a row have failed. After a failure the mailboxes are asked again once, after `MAIL_CLOCK_MS`,
 * not on the poll's whole `FACTS_POLL_MS`; from the streak on, only the poll asks. The question is
 * cleared by an answer, by the unmount and by a change of the identity, and asked nowhere while the
 * page is hidden.
 */

(globalThis as unknown as { React: unknown }).React = React;
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
process.env.NEXT_PUBLIC_API_BASE = "/api";
const h = React.createElement;
const act = (React as unknown as { act: (cb: () => Promise<void> | void) => Promise<void> }).act;

const NOW = new Date("2026-10-19T12:00:00.000Z");
const { MemoryMirrorStore, OhmailEngine } = await import("@ohmail/client-engine");
const { FACTS_POLL_MS, MAIL_CLOCK_MS } = await import(
  "@ohmail/app-logic/mail-state/mail-state-binding"
);

// Loaded here, not inside the first case: under load the whole shell takes longer than a case may.
const { EngineProvider } = await import("../app/shell/engine.js");
const { MailStateProvider } = await import("@ohmail/app/mail-state");
const { useMailState } = await import("@ohmail/app-logic/mail-state/mail-state-binding");

const row = () => ({
  id: "mb_1", address: "rig@example.invalid", status: "connected", errorCode: null, disabledReason: null,
  syncBlockedReason: null, syncBlockedSince: null, lastSyncAt: NOW.toISOString(), createdAt: NOW.toISOString(),
});

let root: Root | null = null;
afterEach(async () => {
  if (root) await act(async () => { root!.unmount(); });
  root = null;
  vi.useRealTimers();
});

/** What the small child below last wrote into the page. */
let shown = { failed: false, addresses: "" };
/** The read a press asks for, as the verbs do after they filed a letter. */
let refresh: () => Promise<void> = async () => {};
const visibility = (state: "hidden" | "visible"): void => {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
};

/** Mounts the real provider over a probe whose every answer the `script` decides; "ok" once spent. */
const mount = async (
  script: Array<"ok" | "fail">,
): Promise<{ calls: () => number; advance: (ms: number) => Promise<void> }> => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  const store = new MemoryMirrorStore();
  await store.load();
  const engine = new OhmailEngine({
    store, now: () => NOW,
    adapter: {
      sync: async () => ({ changes: { creates: [], updates: [], moves: [], deletes: [] }, cursor: store.getCursor(), hasMore: false, serverTime: NOW.toISOString() }),
      mutate: async () => ({ changes: [], seq: null }),
      fetchBody: async () => null,
    } as never,
  });
  let calls = 0;
  const queue = [...script];
  const probe = async (): Promise<ReturnType<typeof row>[]> => {
    calls++;
    const next = queue.shift() ?? "ok";
    if (next === "fail") throw new Error("the wire is down");
    return structuredClone([row()]);
  };

  function Watch(): React.ReactElement {
    const b = useMailState();
    refresh = b.refresh;
    shown = {
      failed: b.rosterFailed === true,
      addresses: (b.mailboxes ?? []).map((m) => m.address).join(","),
    };
    return h("div", { "data-testid": "watch" }, `${shown.failed}|${shown.addresses}`);
  }
  shown = { failed: false, addresses: "" };
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(h(NextIntlClientProvider, {
      locale: "en", messages: messages as never, timeZone: "UTC", now: NOW,
      children: h(EngineProvider as never, {
        demo: false, engine,
        children: h(MailStateProvider as never, { scope: null, probe, mirrored: 0, children: h(Watch) } as never),
      } as never),
    } as never));
  });
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 10; i++) await act(async () => { await Promise.resolve(); });
  };
  await settle();
  const advance = async (ms: number): Promise<void> => {
    await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    await settle();
  };
  return { calls: () => calls, advance };
};

describe("one failed read", () => {
  it("the next poll fails: the mailbox stays, the flag stays down, and MAIL_CLOCK_MS later the mailboxes are asked again", async () => {
    const m = await mount(["ok", "fail"]);
    expect(m.calls()).toBe(1);
    expect(shown.failed).toBe(false);
    expect(shown.addresses).toBe("rig@example.invalid");

    await m.advance(FACTS_POLL_MS);
    expect(m.calls()).toBe(2);
    expect(shown.failed, "one failed read read as an error").toBe(false);
    expect(shown.addresses).toBe("rig@example.invalid");

    await m.advance(MAIL_CLOCK_MS);
    expect(m.calls(), "the mailboxes were not asked again after MAIL_CLOCK_MS").toBe(3);
    expect(shown.failed).toBe(false);
    expect(shown.addresses).toBe("rig@example.invalid");
  });

  it("every read fails: the flag rises at the third, and after it nothing asks early — the poll alone does", async () => {
    const m = await mount(["ok", "fail", "fail", "fail", "fail"]);
    await m.advance(FACTS_POLL_MS);
    expect(shown.failed, "the first failure read as an error").toBe(false);
    expect(m.calls()).toBe(2);
    await m.advance(MAIL_CLOCK_MS);
    expect(shown.failed, "the second failure read as an error").toBe(false);
    expect(m.calls()).toBe(3);
    await m.advance(MAIL_CLOCK_MS);
    expect(m.calls()).toBe(4);
    expect(shown.failed, "three reads in a row failed and the flag stayed down").toBe(true);

    await m.advance(15_000);
    expect(m.calls(), "an early question followed the third failure").toBe(4);
    await m.advance(10_000);
    expect(m.calls(), "the poll did not ask once").toBe(5);
  });

  it("the very first read fails: the flag is up at once, and MAIL_CLOCK_MS later the question is asked again — an answer clears it", async () => {
    const m = await mount(["fail", "ok"]);
    expect(m.calls()).toBe(1);
    expect(shown.failed, "no mailbox could be read yet and the flag stayed down").toBe(true);
    expect(shown.addresses).toBe("");

    await m.advance(MAIL_CLOCK_MS);
    expect(m.calls(), "the mailboxes were not asked again after MAIL_CLOCK_MS").toBe(2);
    expect(shown.failed).toBe(false);
    expect(shown.addresses).toBe("rig@example.invalid");
  });

  it("two failures, an answer, one failure: the count starts anew and the flag stays down", async () => {
    const m = await mount(["fail", "fail", "ok", "fail"]);
    expect(m.calls()).toBe(1);
    expect(shown.failed).toBe(true);
    await m.advance(MAIL_CLOCK_MS);
    expect(m.calls()).toBe(2);
    expect(shown.failed).toBe(true);
    await m.advance(MAIL_CLOCK_MS);
    expect(m.calls()).toBe(3);
    expect(shown.failed, "an answer did not clear the flag").toBe(false);
    expect(shown.addresses).toBe("rig@example.invalid");
    await m.advance(20_000);
    expect(m.calls(), "the poll did not ask").toBe(4);
    expect(shown.failed, "one new failure after an answer read as the whole streak").toBe(false);
    expect(shown.addresses).toBe("rig@example.invalid");
  });

  it("a failure, then the tree comes down: MAIL_CLOCK_MS later nothing is asked", async () => {
    const m = await mount(["ok", "fail"]);
    await m.advance(FACTS_POLL_MS);
    expect(m.calls()).toBe(2);
    await act(async () => { root!.unmount(); });
    root = null;
    await m.advance(2 * MAIL_CLOCK_MS);
    expect(m.calls(), "the early question outlived the tree").toBe(2);
  });

  it("the page is hidden when the early question is due: nothing is asked", async () => {
    const m = await mount(["ok", "fail"]);
    await m.advance(FACTS_POLL_MS);
    expect(m.calls()).toBe(2);
    expect(shown.failed).toBe(false);
    visibility("hidden");
    try {
      await m.advance(MAIL_CLOCK_MS);
      expect(m.calls(), "the hidden page was asked on the early question").toBe(2);
    } finally {
      visibility("visible");
    }
  });

  it("three reads that follow presses fail within a second: that is one failure, and the early question asks again", async () => {
    const m = await mount(["ok", "fail", "fail", "fail", "ok"]);
    for (let i = 0; i < 3; i++) await act(async () => { await refresh(); });
    expect(m.calls()).toBe(4);
    expect(shown.failed, "three presses in a row read as a lasting failure").toBe(false);
    await m.advance(MAIL_CLOCK_MS);
    expect(m.calls()).toBe(5);
    expect(shown.failed).toBe(false);
  });

  it("two failures, then the page is put away: the first failure after the return says nothing yet", async () => {
    const m = await mount(["ok", "fail", "fail", "fail", "ok"]);
    await m.advance(FACTS_POLL_MS);
    await m.advance(MAIL_CLOCK_MS);
    expect(m.calls()).toBe(3);
    try {
      visibility("hidden");
      await m.advance(MAIL_CLOCK_MS);
      expect(m.calls()).toBe(3);
      visibility("visible");
      await m.advance(FACTS_POLL_MS - 2 * MAIL_CLOCK_MS);
      expect(m.calls(), "the poll did not ask").toBe(4);
      expect(shown.failed, "the count outlived the look").toBe(false);
    } finally {
      visibility("visible");
    }
  });
});