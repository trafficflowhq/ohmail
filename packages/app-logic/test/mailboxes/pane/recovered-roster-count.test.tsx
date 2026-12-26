/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { NONE } from "../../../src/mailboxes/pane/calls.js";
import type { MailboxRow } from "../../../src/mailboxes/pane/types.js";
import { useMailboxes } from "../../../src/mailboxes/pane/use-mailboxes.js";

const STAMP = "2026-12-01T00:00:00Z";
const LATER = "2026-12-02T00:00:00Z";

// One mailbox opened in error: its count was 12 when the error set.
function errored(): MailboxRow {
  return {
    id: "oak",
    status: "error",
    messageCount: 12,
    lastSyncAt: STAMP,
    initialImportCompletedAt: STAMP,
  } as unknown as MailboxRow;
}

// The same mailbox after recovery, checked later; the count comes only on a counted list.
function recovered(counts: boolean): MailboxRow {
  const facts: Record<string, unknown> = {
    id: "oak",
    status: "connected",
    lastSyncAt: LATER,
    initialImportCompletedAt: STAMP,
  };
  if (counts) facts.messageCount = 42;
  return facts as unknown as MailboxRow;
}

function wire() {
  const calls: boolean[] = [];
  const list = vi.fn((ask: { counts: boolean }) => {
    calls.push(ask.counts);
    return Promise.resolve({ ok: true, value: [calls.length === 1 ? errored() : recovered(ask.counts)] });
  });
  return { calls, list };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("a recovered mailbox with a newer check earns a fresh count", async () => {
  vi.useFakeTimers();
  const { calls, list } = wire();
  const { result, unmount } = renderHook(() =>
    useMailboxes({ wire: { list, allowance: NONE }, hidden: () => false }),
  );

  await act(async () => {});
  expect(result.current.rows?.[0]?.messageCount).toBe(12);

  await act(async () => {
    await result.current.refresh();
  });
  expect(result.current.rows?.[0]?.messageCount).toBe(42);
  expect(calls).toEqual([true, false, true]);
  unmount();
});

it("a later refresh of the same recovered row reads no count", async () => {
  vi.useFakeTimers();
  const { calls, list } = wire();
  const { result, unmount } = renderHook(() =>
    useMailboxes({ wire: { list, allowance: NONE }, hidden: () => false }),
  );

  await act(async () => {});
  await act(async () => {
    await result.current.refresh();
  });
  await act(async () => {
    await result.current.refresh();
  });
  expect(result.current.rows?.[0]?.messageCount).toBe(42);
  expect(calls).toEqual([true, false, true, false]);
  unmount();
});
