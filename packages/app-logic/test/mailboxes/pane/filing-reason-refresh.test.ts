/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Answered, MailboxId } from "../../../src/mailboxes/connect/types.js";
import type { FilingCalls } from "../../../src/mailboxes/pane/calls.js";
import type { MailboxRow } from "../../../src/mailboxes/pane/types.js";
import { useFilings } from "../../../src/mailboxes/pane/use-checks.js";

let reason: string;
let read: ReturnType<typeof vi.fn>;
let calls: FilingCalls;

beforeEach(() => {
  reason = "read_only";
  read = vi.fn((_id: MailboxId) =>
    Promise.resolve({
      ok: true,
      value: { mailboxId: "M", groups: [{ folder: "F", count: 1, reasons: [{ reason, count: 1 }] }] },
    } satisfies Answered<unknown>),
  );
  calls = { read, retry: vi.fn(), leave: vi.fn() };
});

afterEach(cleanup);

const rowOf = (stuckClass: string, lastClass: string, asOf: string): MailboxRow =>
  ({
    id: "M",
    provider: "imap",
    pendingMoves: 1,
    filing: { stuck: 1, deferred: 1, stuckRefusalClass: stuckClass, lastRefusalClass: lastClass, asOf },
  }) as unknown as MailboxRow;

it("a refusal class change re-reads the filings and the newest read carries the class the row now has", async () => {
  const { result, rerender } = renderHook(({ row }) => useFilings(calls, row, () => {}), {
    initialProps: { row: rowOf("read_only", "read_only", "when one") },
  });
  await act(async () => {});
  expect(read).toHaveBeenCalledTimes(1);

  reason = "over_quota";
  rerender({ row: rowOf("over_quota", "over_quota", "when one") });
  await act(async () => {});
  expect(read).toHaveBeenCalledTimes(2);
  expect(result.current.read).toMatchObject({
    k: "read",
    groups: [{ folder: "F", count: 1, reasons: [{ reason: "over_quota", count: 1 }] }],
  });
});

it("a poll that moves only the read stamp makes no further read once the reason is current", async () => {
  const { rerender } = renderHook(({ row }) => useFilings(calls, row, () => {}), {
    initialProps: { row: rowOf("read_only", "read_only", "when one") },
  });
  await act(async () => {});
  reason = "over_quota";
  rerender({ row: rowOf("over_quota", "over_quota", "when one") });
  await act(async () => {});
  expect(read).toHaveBeenCalledTimes(2);

  rerender({ row: rowOf("over_quota", "over_quota", "when two") });
  await act(async () => {});
  expect(read).toHaveBeenCalledTimes(2);
});
