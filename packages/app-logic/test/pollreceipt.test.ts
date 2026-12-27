/** @vitest-environment jsdom */
/**
 * A mailbox that failed the first poll must stay named until a later poll carries a scan stamp at
 * or after the requested time; a connected row without such a stamp has not confirmed a new scan.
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

const SILENT = { status: "connected", lastSyncAt: null };
const RECOVERED = { status: "connected", lastSyncAt: "2026-12-01T00:00:03.000Z" };
const FIRST_TURN = [
  { id: "A", status: "error", errorCode: "connect", lastSyncAt: null },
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

describe("a failed mailbox stays named until its new scan is confirmed", () => {
  it("keeps naming the mailbox the second poll never stamped", async () => {
    const second = [
      { id: "A", ...SILENT },
      { id: "B", ...RECOVERED },
    ];
    expect(await settle(second)).toEqual({ key: "pullMailboxFailed", mailboxId: "A" });
  });

  it("keeps naming the mailbox whose stamp sits a second before the request", async () => {
    const second = [
      { id: "A", status: "connected", lastSyncAt: "2026-11-30T23:59:59.000Z" },
      { id: "B", ...RECOVERED },
    ];
    expect(await settle(second)).toEqual({ key: "pullMailboxFailed", mailboxId: "A" });
  });

  it("settles clean once the stamped mailbox matches the request time", async () => {
    const second = [
      { id: "A", status: "connected", lastSyncAt: "2026-12-01T00:00:00.000Z" },
      { id: "B", ...RECOVERED },
    ];
    expect(await settle(second)).toEqual({ key: "pullCurrent" });
  });
});
