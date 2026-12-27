/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { NONE } from "../../../src/mailboxes/pane/calls.js";
import type { Refusal } from "../../../src/mailboxes/connect/types.js";
import type { MailboxRow } from "../../../src/mailboxes/pane/types.js";
import { useMailboxes } from "../../../src/mailboxes/pane/use-mailboxes.js";

// The sister test's refusal shape, cast the same way.
function refusal(): Refusal {
  return { status: 503, code: null, message: "slow", details: {} } as unknown as Refusal;
}

// The oak row from mailbox-recovery-total.test.tsx, with its count.
const oak = {
  id: "oak",
  status: "connected",
  lastSyncAt: "2026-12-01T00:00:00Z",
  initialImportCompletedAt: "2026-12-01T00:00:00Z",
  messageCount: 42,
} as unknown as MailboxRow;

afterEach(() => {
  cleanup();
});

it("a deferred read superseded by a refused refresh does not settle the write", async () => {
  const calls: boolean[] = [];
  let release: ((answer: { ok: true; value: readonly MailboxRow[] }) => void) | undefined;
  const held = new Promise<{ ok: true; value: readonly MailboxRow[] }>((done) => {
    release = done;
  });
  const list = vi.fn((ask: { counts: boolean }) => {
    calls.push(ask.counts);
    if (calls.length === 1) return Promise.resolve({ ok: true, value: [] });
    if (calls.length === 2) return held;
    if (calls.length === 3) return Promise.resolve({ ok: false, refusal: refusal() });
    return Promise.resolve({ ok: true, value: [oak] });
  });
  const { result, unmount } = renderHook(() =>
    useMailboxes({ wire: { list, allowance: NONE }, hidden: () => false }),
  );

  await act(async () => {});

  // The write's own read stays unanswered while a later refresh is refused.
  let pending: Promise<boolean>;
  act(() => {
    pending = result.current.afterWrite();
  });
  let refreshed: boolean | undefined;
  await act(async () => {
    refreshed = await result.current.refresh();
  });
  expect(refreshed).toBe(false);
  expect(result.current.refused?.status).toBe(503);

  // The held read answers only after the refusal; it lost its claim, so it settles nothing.
  let settled: boolean | undefined;
  await act(async () => {
    release!({ ok: true, value: [oak] });
    settled = await pending;
  });
  expect(settled).toBe(false);
  expect(result.current.behind).toBe(true);
  expect(result.current.rows).toEqual([]);
  expect(result.current.refused?.status).toBe(503);

  // A refresh that answers with the mailbox settles the write and clears the refusal.
  await act(async () => {
    await result.current.refresh();
  });
  expect(result.current.behind).toBe(false);
  expect(result.current.refused).toBeNull();
  expect(result.current.rows?.map((m) => m.id)).toEqual(["oak"]);
  unmount();
});
