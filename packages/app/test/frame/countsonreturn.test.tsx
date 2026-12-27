/** @vitest-environment jsdom */
/**
 * The activity card returns: while hidden it waits on the document instead of arming a poll
 * timer, and one list runs the moment the document becomes visible again.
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
  const baseline = vi.getTimerCount();
  const list = vi.fn(() => Promise.resolve({ ok: true, value: [] }));
  const hidden = vi.spyOn(Document.prototype, "hidden", "get").mockReturnValue(false);
  const host = { engine: {}, wires: { mailboxes: { list } } } as unknown as HostContract;
  const trigger = { current: document.createElement("button") };
  const view = renderHook(() => useActivitySnapshot(host, true, trigger));
  return { ...view, baseline, list, hidden };
}

async function mountedList() {
  const view = mount();
  await act(async () => undefined);
  expect(view.list).toHaveBeenCalledTimes(1);
  return view;
}

describe("counts as soon as the card returns", () => {
  it("reads at once when the document shows, and waits on it while hidden", async () => {
    const view = await mountedList();
    view.hidden.mockReturnValue(true);
    act(() => {
      vi.advanceTimersByTime(5100);
    });
    expect(view.list).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(view.baseline);
    view.hidden.mockReturnValue(false);
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(view.list).toHaveBeenCalledTimes(2);
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(view.list).toHaveBeenCalledTimes(2);
  });

  it("stops waiting on the document once the card unmounts", async () => {
    const view = await mountedList();
    view.hidden.mockReturnValue(true);
    act(() => {
      vi.advanceTimersByTime(5100);
    });
    view.hidden.mockReturnValue(false);
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(view.list).toHaveBeenCalledTimes(2);
    view.hidden.mockReturnValue(true);
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    view.unmount();
    view.hidden.mockReturnValue(false);
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(view.list).toHaveBeenCalledTimes(2);
  });
});
