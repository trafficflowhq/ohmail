/** @vitest-environment jsdom */
/** A mailbox disconnected during a pull retires from the check count, not waits on it. */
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
        requested: 0,
        mailboxes: [] as { id: string; requestedAt: string }[],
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

const REQUESTED_AT = "2026-12-01T00:00:00.000Z";
const DISABLED = { status: "disabled", errorCode: "connect" };
const SETTLED = { status: "connected", lastSyncAt: "2026-12-01T00:00:03.000Z" };

/** The pull asks for exactly these ids. */
function request(ids: string[]) {
  world.engine.requestPull = () =>
    Promise.resolve({
      requested: ids.length,
      mailboxes: ids.map((id) => ({ id, requestedAt: REQUESTED_AT })),
    });
}

/** Pull, then let the given time pass with the answers ready up front. */
async function pull(facts: () => unknown[], ms: number) {
  const probe = vi.fn(async () => facts()) as unknown as MailboxProbe;
  const { result, unmount } = renderHook(() => usePullNewMail(probe));
  await act(async () => {
    result.current.pull();
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  const outcome = { ...result.current };
  unmount();
  return outcome;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a mailbox disconnected during a pull", () => {
  it("retires the disconnected mailbox from the check count and finishes with the peer's answer", async () => {
    request(["west", "east"]);
    const outcome = await pull(
      () => [
        { id: "west", ...DISABLED },
        { id: "east", ...SETTLED },
      ],
      2_000,
    );
    expect(outcome.pulling).toBe(false);
    expect(outcome.checking).toBe(0);
    expect([...(outcome.checks?.keys() ?? [])]).toEqual(["east"]);
    expect(outcome.result).toEqual({ key: "pullCurrent" });
  });

  it("settles with nothing left when the only requested mailbox is disconnected", async () => {
    request(["west"]);
    const outcome = await pull(() => [{ id: "west", ...DISABLED }], 2_000);
    expect(outcome.pulling).toBe(false);
    expect(outcome.checking).toBe(0);
    expect(outcome.checks?.size).toBe(0);
    expect(outcome.result).toBeUndefined();
  });

  it("keeps waiting on a mailbox that never answers", async () => {
    request(["west", "east"]);
    const outcome = await pull(() => [{ id: "east", ...SETTLED }], 5_000);
    expect(outcome.checking).toBe(1);
    expect(outcome.result?.key).toBe("pullPending");
  });
});
