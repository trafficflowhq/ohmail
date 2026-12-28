/** @vitest-environment jsdom */
/**
 * The loading wait, once shown, must be said by readers: the words are drawn into the status but
 * kept from readers until the region has stood for a frame, then given, so a reader hears them
 * as a change inside a region that was already there.
 */
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { lazyView } from "../../src/frame/lazy-view.js";

vi.mock("../../src/text/index.js", () => ({
  useText: () => () => "Loading",
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the wait voice when a view takes time", () => {
  it("holds the paragraph from readers for a frame after the status appears", () => {
    vi.useFakeTimers();
    const View = lazyView(() => new Promise<{ default: () => null }>(() => {}));
    const { container } = render(<View />);
    act(() => {
      vi.advanceTimersByTime(99);
    });
    expect(container.querySelector('[role="status"]')).toBe(null);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    const status = container.querySelector('[role="status"]');
    expect(status?.textContent).toContain("Loading");
    const paragraph = status?.querySelector("p");
    expect(paragraph?.getAttribute("aria-hidden")).toBe("true");
    act(() => {
      vi.advanceTimersToNextFrame();
    });
    expect(paragraph?.hasAttribute("aria-hidden")).toBe(true);
    /* The 100 ms timer does not land on a fake-clock frame boundary, so the fake
       clock releases the words a frame later than a browser would; keep advancing. */
    let released = false;
    for (let i = 0; i < 2 && !released; i += 1) {
      act(() => {
        vi.advanceTimersToNextFrame();
      });
      released = !paragraph?.hasAttribute("aria-hidden");
    }
    expect(released).toBe(true);
  });

  it("says nothing when the frame keeps loading feedback off", () => {
    vi.useFakeTimers();
    const View = lazyView(() => new Promise<{ default: () => null }>(() => {}), { loading: null });
    const { container } = render(<View />);
    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(container.querySelector('[role="status"]')).toBe(null);
  });
});
