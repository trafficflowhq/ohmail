/** @vitest-environment jsdom */
/**
 * A pull result must name the mailbox that is still failing when the checks settle: a mailbox
 * that recovers on a later poll no longer counts, and a later failure replaces an earlier one.
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePullNewMail } from "../src/session/pull-new-mail.js";
import type { MailboxProbe } from "../src/mail-state/mail-state-binding.js";

const world = vi.hoisted(() => {
  const engine = {
    pullAvailable: () => true,
    read: () => ({ entries: () => [], list: () => [] }),
    syncOnce: () => Promise.resolve(),
    requestPull: () =>
      Promise.resolve({
        requested: 2,
        mailboxes: [
          { id: "A", requestedAt: "2026-12-01T00:00:00.000Z" },
          { id: "B", requestedAt: "2026-12-01T00:00:00.000Z" },
        ],
      }),
  };
  return { engine };
});

vi.mock("../src/engine/context.js", () => ({
  useEngine: () => world.engine,
  useDemoMode: () => false,
}));
vi.mock("../src/session/browser-online.js", () => ({
  useBrowserOnline: () => true,
}));

/** Only the fields the settle reads. */
const DOWN = { status: "error", errorCode: "connect", lastSyncAt: null };
const RECOVERED = { status: "connected", lastSyncAt: "2026-12-01T00:00:03.000Z" };
const SILENT = { status: "connected", lastSyncAt: null };
const FIRST_TURN = [
  { id: "A", ...DOWN },
  { id: "B", ...SILENT },
];

/** Pull, then let two poll turns pass; the second turn's answers are given up front. */
async function settle(second: unknown[]) {
  let turn = 0;
  const probe = vi.fn(async () => {
    turn += 1;
    return turn === 1 ? FIRST_TURN : second;
  }) as unknown as MailboxProbe;
  const { result, unmount } = renderHook(() => usePullNewMail(probe));
  await act(async () => {
    result.current.pull();
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(4_000);
  });
  unmount();
  return result.current.result;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a mailbox that fails only on an early poll", () => {
  it("reports nothing failing once both mailboxes recover", async () => {
    const both = [
      { id: "A", ...RECOVERED },
      { id: "B", ...RECOVERED },
    ];
    expect(await settle(both)).toEqual({ key: "pullCurrent" });
  });

  it("names the mailbox that still fails when the other one recovers", async () => {
    const mixed = [
      { id: "A", ...RECOVERED },
      { id: "B", ...DOWN },
    ];
    expect(await settle(mixed)).toEqual({ key: "pullMailboxFailed", mailboxId: "B" });
  });

  it("keeps naming the mailbox that stays failed while the other one recovers", async () => {
    const mixed = [
      { id: "A", ...DOWN },
      { id: "B", ...RECOVERED },
    ];
    expect(await settle(mixed)).toEqual({ key: "pullMailboxFailed", mailboxId: "A" });
  });
});
