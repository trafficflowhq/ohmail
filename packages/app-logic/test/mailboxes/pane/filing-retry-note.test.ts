/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Answered, MailboxId } from "../../../src/mailboxes/connect/types.js";
import type { FilingCalls } from "../../../src/mailboxes/pane/calls.js";
import type { MailboxRow } from "../../../src/mailboxes/pane/types.js";
import { useFilings } from "../../../src/mailboxes/pane/use-checks.js";

const group = (count: number) => ({ mailboxId: "M", groups: [{ folder: "F", count, reasons: [] }] });

const rowOf = (stuck: number): MailboxRow =>
  ({ id: "M", provider: "imap", filing: { stuck } }) as unknown as MailboxRow;

let pending: (answer: Answered<unknown>) => void;
let reads: number;
let retryAnswers: Array<Answered<unknown>>;
let read: ReturnType<typeof vi.fn>;
let retry: ReturnType<typeof vi.fn>;
let calls: FilingCalls;

beforeEach(() => {
  reads = 0;
  pending = () => {};
  retryAnswers = [
    { ok: false, refusal: { status: 500 } } as unknown as Answered<unknown>,
    { ok: true, value: { reset: 2, skipped: 0 } } as unknown as Answered<unknown>,
  ];
  read = vi.fn((_id: MailboxId) => {
    reads += 1;
    if (reads < 3) return Promise.resolve({ ok: true, value: group(2) });
    return new Promise<Answered<unknown>>((resolve) => {
      pending = resolve;
    });
  });
  retry = vi.fn(() => Promise.resolve(retryAnswers.shift()!));
  calls = { read, retry, leave: vi.fn() };
});

afterEach(cleanup);

it("a new retry press clears the earlier failed note while its read waits", async () => {
  const { result } = renderHook(() => useFilings(calls, rowOf(2), () => {}));
  await act(async () => {});

  await act(async () => {
    result.current.retry("F");
  });
  expect(result.current.note).toEqual({ k: "failed" });
  expect(result.current.busy).toBe(false);

  await act(async () => {
    result.current.retry("F");
  });
  expect(result.current.busy).toBe(true);
  expect(result.current.note).toBe(null);

  await act(async () => {
    pending({ ok: true, value: group(0) });
  });
  expect(result.current.busy).toBe(false);
  expect(result.current.note).toEqual({ k: "retried", count: 2 });
  expect(retry).toHaveBeenCalledTimes(2);
});
