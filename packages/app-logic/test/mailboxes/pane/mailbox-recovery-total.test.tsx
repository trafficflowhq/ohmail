/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { NONE } from "../../../src/mailboxes/pane/calls.js";
import type { Refusal } from "../../../src/mailboxes/connect/types.js";
import type { MailboxRow } from "../../../src/mailboxes/pane/types.js";
import { useMailboxes } from "../../../src/mailboxes/pane/use-mailboxes.js";

const STAMP = "2026-12-01T00:00:00Z";

// The sister test's refusal shape, cast the same way.
function refusal(status: number, code: string): Refusal {
  return { status, code, message: "", details: {} } as unknown as Refusal;
}

// One connected mailbox; the count comes only on a counted list.
function row(counts: boolean): MailboxRow {
  const facts: Record<string, unknown> = {
    id: "oak",
    status: "connected",
    lastSyncAt: STAMP,
    initialImportCompletedAt: STAMP,
  };
  if (counts) facts.messageCount = 42;
  return facts as unknown as MailboxRow;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("the first list after a refused opening still earns a counted read", async () => {
  vi.useFakeTimers();
  const calls: boolean[] = [];
  const list = vi.fn((ask: { counts: boolean }) => {
    calls.push(ask.counts);
    if (calls.length === 1) return Promise.resolve({ ok: false, refusal: refusal(503, "offline") });
    return Promise.resolve({ ok: true, value: [row(ask.counts)] });
  });
  const { result, unmount } = renderHook(() =>
    useMailboxes({ wire: { list, allowance: NONE }, hidden: () => false }),
  );

  await act(async () => {});
  expect(result.current.refused?.code).toBe("offline");

  await act(async () => {
    await result.current.refresh();
  });
  expect(result.current.refused).toBeNull();
  expect(result.current.rows?.[0]?.messageCount).toBe(42);

  await act(async () => {
    await result.current.refresh();
  });
  expect(result.current.rows?.[0]?.messageCount).toBe(42);
  expect(calls).toEqual([true, false, true, false]);
  unmount();
});
