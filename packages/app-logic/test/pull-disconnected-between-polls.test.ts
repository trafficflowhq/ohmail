/** @vitest-environment jsdom */
/**
 * A mailbox that failed on the first poll and is disabled by the second must not be reported as
 * still failing when the checks settle: only an explicit disabled fact clears a recorded outage.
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
        requested: 1,
        mailboxes: [{ id: "B", requestedAt: "2026-12-01T00:00:00.000Z" }],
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
const DISABLED = { status: "disabled", errorCode: "connect" };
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
  const probes = probe.mock.calls.length;
  unmount();
  return { outcome: result.current.result, probes };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a mailbox disconnected between the polls", () => {
  it("reports nothing failing when the mailbox that failed first is disabled by the second poll", async () => {
    const second = [
      { id: "A", ...DISABLED },
      { id: "B", ...RECOVERED },
    ];
    const { outcome, probes } = await settle(second);
    expect(probes).toBe(2);
    expect(outcome).toEqual({ key: "pullCurrent" });
  });

  it("still names the mailbox that stays failed across both polls", async () => {
    const second = [
      { id: "A", ...DOWN },
      { id: "B", ...RECOVERED },
    ];
    const { outcome, probes } = await settle(second);
    expect(probes).toBe(2);
    expect(outcome).toEqual({ key: "pullMailboxFailed", mailboxId: "A" });
  });
});
