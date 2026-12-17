import { afterEach, expect, it, vi } from "vitest";
import { changeWait, phoneChangeWait } from "../src/session/change-wait.js";

afterEach(() => {
  vi.useRealTimers();
});

it("uses one foreground wait at a time, ignores a quiet reply and stops on close", async () => {
  vi.useFakeTimers();
  const seen: string[] = [];
  let last: AbortSignal | null | undefined;
  const stream = changeWait(async (_path: string, init: RequestInit) => {
    seen.push(new Headers(init.headers).get("x-ohmail-wait")!);
    last = init.signal;
    if (seen.length > 3) return new Promise<Response>(() => {});
    return Response.json({ seq: seen.length === 3 ? "7" : "6" });
  });
  const opened = vi.fn();
  const sync = vi.fn();
  stream.addEventListener("open", opened);
  stream.addEventListener("sync", sync);
  await vi.advanceTimersByTimeAsync(3_000);
  expect(seen).toEqual(["start", "6", "6", "7"]);
  expect(opened).toHaveBeenCalledOnce();
  expect(sync).toHaveBeenCalledOnce();
  stream.close();
  expect(last?.aborted).toBe(true);
  await vi.advanceTimersByTimeAsync(90_000);
  expect(seen).toHaveLength(4);
});

it("hands a refusal back to the scheduler without retrying on its own", async () => {
  vi.useFakeTimers();
  const fetch = vi.fn(async () => new Response(null, { status: 429 }));
  const stream = changeWait(fetch);
  const failed = vi.fn();
  stream.addEventListener("error", failed);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(stream.readyState).toBe(2);
  expect(failed).toHaveBeenCalledOnce();
  expect(fetch).toHaveBeenCalledOnce();
});

it("drops the deadline on close even if the transport ignores abort", async () => {
  vi.useFakeTimers();
  const stream = changeWait(() => new Promise<Response>(() => {}));
  await vi.advanceTimersByTimeAsync(1);
  stream.close();
  expect(vi.getTimerCount()).toBe(0);
});

it("asks a phone host without waits only once per session", async () => {
  vi.useFakeTimers();
  const send = vi.fn(async () => Response.json({ features: {} }));
  const make = phoneChangeWait(send);
  const stream = make();
  await vi.advanceTimersByTimeAsync(1);
  expect(stream?.readyState).toBe(2);
  expect(make()).toBeNull();
  expect(send).toHaveBeenCalledOnce();
});

it("groups continuous history updates without delaying the first changes", async () => {
  vi.useFakeTimers();
  let reads = 0;
  const send = async () => Response.json({ seq: String(++reads) });
  const stream = changeWait(send);
  const sync = vi.fn();
  stream.addEventListener("sync", sync);
  try {
    await vi.advanceTimersByTimeAsync(1_600);
    expect(sync).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(58_400);
    expect(reads).toBeLessThanOrEqual(20);
    expect(sync.mock.calls.length).toBeGreaterThanOrEqual(10);
  } finally {
    stream.close();
  }
});
