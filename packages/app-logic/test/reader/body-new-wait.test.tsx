// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { useLayoutEffect } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { BODY_FETCH_TIMEOUT_MS } from "@ohmail/client-engine";
import { useBodyStalled } from "../../src/reader/open-conversation.js";

const trace: boolean[] = [];

function Probe({ id, attempt }: { id: string; attempt: number }) {
  const stalled = useBodyStalled(id, true, attempt);
  useLayoutEffect(() => {
    trace.push(stalled);
  });
  return null;
}

const WAIT_BOUND = BODY_FETCH_TIMEOUT_MS * 2 + 3_000;

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  trace.length = 0;
});

it("a retried letter shows no stalled failure on its first frame", () => {
  vi.useFakeTimers();

  // Case one: the wait expires and the letter shows as stalled.
  const view = render(<Probe id="first letter" attempt={0} />);
  act(() => {
    vi.advanceTimersByTime(WAIT_BOUND);
  });
  expect(trace).toEqual([false, true]);

  // Case two: retrying the same letter starts over with no failure on the first frame.
  trace.length = 0;
  view.rerender(<Probe id="first letter" attempt={1} />);
  expect(trace[0]).toBe(false);
  act(() => {
    vi.advanceTimersByTime(WAIT_BOUND);
  });
  expect(trace[trace.length - 1]).toBe(true);

  // Switching from the stalled letter to another also starts clean.
  trace.length = 0;
  view.rerender(<Probe id="second letter" attempt={0} />);
  expect(trace[0]).toBe(false);
});
