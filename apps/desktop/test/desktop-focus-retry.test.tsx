/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { LocalAiStatus } from "../src/local-ai.js";
import { AI_STATUS_RETRY_MS, useLocalAiStatus } from "../src/local-ai-status.js";

/**
 * A focus that gets an answer stops the retries the earlier empty read queued.
 * Without this, the first timer tick after the answer asks a third time: the window shows
 * its result while a queued read keeps running behind it.
 */

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const UNSET: LocalAiStatus = {
  provider: null,
  available: false,
  unavailableReason: "not_configured",
  contentGoesTo: null,
  settings: {
    provider: null,
    anthropic: { classifyModel: "claude-haiku-4-5-20251001", draftModel: "claude-sonnet-5", hasKey: false },
    openai: { classifyModel: "gpt-4.1-mini", draftModel: "gpt-4.1", hasKey: false },
    ollama: { baseUrl: "http://127.0.0.1:11434", classifyModel: "llama3.2", draftModel: "llama3.2" },
  },
  probe: null,
  canStoreKey: true,
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** Settles the promise the mount started, so the state after it is the state the test sees. */
async function flush(): Promise<void> {
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
}

async function focus(): Promise<void> {
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  await flush();
}

function emptyThenUnset(): () => Promise<LocalAiStatus | null> {
  let first = true;
  return () => {
    if (first) {
      first = false;
      return Promise.resolve(null);
    }
    return Promise.resolve(UNSET);
  };
}

it("a focus that answers stops the retry the empty read already queued", async () => {
  const read = vi.fn(emptyThenUnset());
  const { result, unmount } = renderHook(() => useLocalAiStatus("local", true, read));
  await flush();
  expect(read, "the opening read found nothing").toHaveBeenCalledTimes(1);
  await focus();
  expect(read, "the focus read found the answer").toHaveBeenCalledTimes(2);
  expect(result.current[0]).toBe(UNSET);
  await act(async () => { await vi.advanceTimersByTimeAsync(AI_STATUS_RETRY_MS[0]!); });
  await focus();
  expect(read, "the answer ends every further ask, timer tick or focus alike").toHaveBeenCalledTimes(2);
  unmount();
});

it("a window closed before the first retry asks nothing after it", async () => {
  const read = vi.fn(emptyThenUnset());
  const { unmount } = renderHook(() => useLocalAiStatus("local", true, read));
  await flush();
  expect(read, "the opening read found nothing").toHaveBeenCalledTimes(1);
  unmount();
  await act(async () => { await vi.advanceTimersByTimeAsync(AI_STATUS_RETRY_MS[0]!); });
  expect(read, "the queued retry dies with the window").toHaveBeenCalledTimes(1);
});