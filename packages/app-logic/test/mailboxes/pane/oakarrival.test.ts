/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { NONE } from "../../../src/mailboxes/pane/calls.js";
import type { MailboxRow } from "../../../src/mailboxes/pane/types.js";
import { useMailboxes } from "../../../src/mailboxes/pane/use-mailboxes.js";

const IMPORTED = "2026-12-01T00:00:00Z";
const CHECKED = "2026-12-02T00:00:00Z";

// An empty opening, then the same mailbox arrives on an uncounted poll in error. Its count comes
// only on counted requests after the opening.
function wire(imported: string | null) {
  const calls: boolean[] = [];
  const list = vi.fn((ask: { counts: boolean }) => {
    calls.push(ask.counts);
    if (calls.length === 1) return Promise.resolve({ ok: true, value: [] as readonly MailboxRow[] });
    const facts: Record<string, unknown> = {
      id: "oak",
      status: "error",
      lastSyncAt: CHECKED,
      initialImportCompletedAt: imported,
    };
    if (ask.counts) facts.messageCount = 42;
    return Promise.resolve({ ok: true, value: [facts as unknown as MailboxRow] });
  });
  return { calls, list };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("a mailbox already imported that first appears in error earns its count", async () => {
  vi.useFakeTimers();
  const { calls, list } = wire(IMPORTED);
  const { result, unmount } = renderHook(() =>
    useMailboxes({ wire: { list, allowance: NONE }, hidden: () => false }),
  );

  await act(async () => {});
  expect(result.current.rows).toEqual([]);

  await act(async () => {
    await result.current.refresh();
  });
  expect(calls).toEqual([true, false, true]);
  expect(result.current.rows?.[0]?.messageCount).toBe(42);
  unmount();
});

it("a later refresh of the same errored row asks for no new count", async () => {
  vi.useFakeTimers();
  const { calls, list } = wire(IMPORTED);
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
  expect(calls).toEqual([true, false, true, false]);
  expect(result.current.rows?.[0]?.messageCount).toBe(42);
  unmount();
});

it("a mailbox still importing keeps its count back", async () => {
  vi.useFakeTimers();
  const { calls, list } = wire(null);
  const { result, unmount } = renderHook(() =>
    useMailboxes({ wire: { list, allowance: NONE }, hidden: () => false }),
  );

  await act(async () => {});
  await act(async () => {
    await result.current.refresh();
  });
  expect(calls).toEqual([true, false]);
  expect(result.current.rows?.[0]?.messageCount).toBeUndefined();
  unmount();
});
