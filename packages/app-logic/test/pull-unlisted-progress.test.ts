/** @vitest-environment jsdom */
/**
 * A pull can ask for more mailboxes than the ring lists. The checking count must keep counting
 * the mailboxes the ring never named, for as long as the watch runs.
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePullNewMail } from "../src/session/pull-new-mail.js";
import type { MailboxProbe } from "../src/mail-state/mail-state-binding.js";

const world = vi.hoisted(() => {
  const state = { requested: 3 };
  const engine = {
    pullAvailable: () => true,
    read: () => ({ entries: () => [] }),
    syncOnce: () => Promise.resolve(),
    requestPull: () =>
      Promise.resolve({
        requested: state.requested,
        mailboxes: [
          { id: "A", requestedAt: "2026-12-01T00:00:00.000Z" },
          { id: "B", requestedAt: "2026-12-01T00:00:00.000Z" },
        ],
      }),
  };
  return { engine, state };
});

vi.mock("../src/engine/context.js", () => ({
  useEngine: () => world.engine,
  useDemoMode: () => false,
}));
vi.mock("../src/session/browser-online.js", () => ({
  useBrowserOnline: () => true,
}));

/** Only the fields the settle reads: one mailbox answers, one never answers. */
const ANSWERS = [
  { id: "A", status: "connected", lastSyncAt: "2026-12-01T00:01:00.000Z" },
  { id: "B", status: "connected", lastSyncAt: null },
];

beforeEach(() => {
  vi.useFakeTimers();
  world.state.requested = 3;
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a pull with mailboxes the ring never listed", () => {
  it("keeps counting the unlisted mailboxes after a mailbox answers", async () => {
    const probe = vi.fn(async () => ANSWERS) as unknown as MailboxProbe;
    const { result, unmount } = renderHook(() => usePullNewMail(probe));
    await act(async () => {
      result.current.pull();
    });
    expect(result.current.checking).toBe(3);
    expect(result.current.pulling).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(result.current.checking).toBe(2);
    expect(result.current.pulling).toBe(true);
    expect(result.current.checks?.size).toBe(2);
    unmount();
  });

  it("counts only what remains when the ring listed every mailbox it asked for", async () => {
    world.state.requested = 2;
    const probe = vi.fn(async () => ANSWERS) as unknown as MailboxProbe;
    const { result, unmount } = renderHook(() => usePullNewMail(probe));
    await act(async () => {
      result.current.pull();
    });
    expect(result.current.checking).toBe(2);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(result.current.checking).toBe(1);
    unmount();
  });
});
