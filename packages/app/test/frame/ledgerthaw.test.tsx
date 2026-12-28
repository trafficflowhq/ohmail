/** @vitest-environment jsdom */
/**
 * The open activity card after a day with its poll timer frozen: advancing only the wall
 * clock still makes the pending read due, and the return events spend it exactly once.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type HostContract } from "../../src/host/index.js";
import { useActivitySnapshot } from "../../src/frame/sync-activity.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function mount() {
  vi.useFakeTimers();
  const settled: readonly never[][] = [];
  const list = vi.fn(() => {
    const value: never[] = [];
    settled.push(value);
    return Promise.resolve({ ok: true, value });
  });
  const hidden = vi.spyOn(Document.prototype, "hidden", "get").mockReturnValue(false);
  const host = { engine: {}, wires: { mailboxes: { list } } } as unknown as HostContract;
  const trigger = { current: document.createElement("button") };
  const view = renderHook(() => useActivitySnapshot(host, true, trigger));
  return { ...view, settled, list, hidden };
}

function sendReturnEvents() {
  document.dispatchEvent(new Event("visibilitychange"));
  window.dispatchEvent(new Event("pageshow"));
}

describe("the card after a day with the poll timer frozen", () => {
  it("reads on the return once the wall clock alone has passed the poll", async () => {
    const view = mount();
    await act(async () => undefined);
    expect(view.list).toHaveBeenCalledTimes(1);
    expect(view.result.current?.rows).toBe(view.settled[0]);
    view.hidden.mockReturnValue(true);
    act(() => {
      vi.setSystemTime(Date.now() + 86_400_000);
    });
    view.hidden.mockReturnValue(false);
    await act(async () => {
      sendReturnEvents();
    });
    expect(view.list).toHaveBeenCalledTimes(2);
    expect(view.result.current?.rows).toBe(view.settled[1]);
    expect(view.settled[1]).not.toBe(view.settled[0]);
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    await act(async () => undefined);
    expect(view.list).toHaveBeenCalledTimes(3);
    expect(view.result.current?.rows).toBe(view.settled[2]);
  });

  it("keeps the five second cadence, and goes silent once unmounted", async () => {
    const view = mount();
    await act(async () => undefined);
    expect(view.list).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    await act(async () => {
      sendReturnEvents();
    });
    expect(view.list).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(4000);
    });
    await act(async () => undefined);
    expect(view.list).toHaveBeenCalledTimes(2);
    view.unmount();
    act(() => {
      vi.setSystemTime(Date.now() + 86_400_000);
    });
    sendReturnEvents();
    expect(view.list).toHaveBeenCalledTimes(2);
  });
});
