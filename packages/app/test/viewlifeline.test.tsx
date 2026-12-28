/** @vitest-environment jsdom */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChunkLoadContext, LoadFailed } from "../src/frame/lazy-view.js";

vi.mock("../src/text/index.js", () => ({
  useText: () => (key: string) => key,
}));

afterEach(() => {
  cleanup();
});

describe("a failed view explains itself to its button", () => {
  it("points each try-again button at its own paragraph", () => {
    const firstRetry = vi.fn();
    const secondRetry = vi.fn();
    const { getAllByRole } = render(
      <div>
        <LoadFailed onRetry={firstRetry} />
        <LoadFailed onRetry={secondRetry} />
      </div>,
    );
    const alerts = getAllByRole("alert");
    expect(alerts).toHaveLength(2);
    const buttons = getAllByRole("button");
    expect(buttons).toHaveLength(2);
    const firstId = buttons[0]?.getAttribute("aria-describedby");
    const secondId = buttons[1]?.getAttribute("aria-describedby");
    expect(firstId).toBeTruthy();
    expect(secondId).toBeTruthy();
    expect(firstId).not.toBe(secondId);
    for (const alert of alerts) {
      const paragraph = alert.querySelector("p");
      const button = alert.querySelector("button");
      expect(button?.getAttribute("aria-describedby")).toBe(paragraph?.id);
    }
  });

  it("retries in place while a remedy waits without a reported replacement", () => {
    const firstRetry = vi.fn();
    const retry = vi.fn();
    const reload = vi.fn();
    const { getAllByRole } = render(
      <div>
        <LoadFailed onRetry={firstRetry} />
        <ChunkLoadContext.Provider value={{ replaced: async () => true, reload }}>
          <LoadFailed onRetry={retry} />
        </ChunkLoadContext.Provider>
      </div>,
    );
    const buttons = getAllByRole("button");
    fireEvent.click(buttons[1] as HTMLElement);
    expect(retry).toHaveBeenCalledTimes(1);
    expect(firstRetry).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });
});
