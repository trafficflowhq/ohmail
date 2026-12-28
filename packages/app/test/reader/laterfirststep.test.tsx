/** @vitest-environment jsdom */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { RunReadingHead } from "../../src/reader/actions/ReplyRun.js";

/**
 * The position of the first letter of a run arrives already holding its words: the count line is drawn at once
 * but kept from a screen reader for two frames, then given, so a live reader hears the arrival instead of
 * missing it. A later step changes the standing region and is said by itself.
 */

vi.mock("../../src/text/index.js", () => ({
  useText: () => (key: string, args?: { step: number; total: number }) =>
    key === "run.progress" && args !== undefined ? `${args.step} of ${args.total}` : key,
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("the first position says its words on arrival, not from the first paint", () => {
  vi.useFakeTimers();
  const view = render(<RunReadingHead subject="Travel" run={null} />);
  expect(screen.queryByRole("status")).toBeNull();

  view.rerender(
    <RunReadingHead subject="Travel" run={{ at: "a", step: 1, total: 3, skip: vi.fn(), exit: vi.fn() }} />,
  );
  const status = screen.getByRole("status");
  expect(status.textContent).toContain("1 of 3");
  const held = status.querySelector("span[aria-hidden='true']");
  expect(held?.textContent).toBe("1 of 3");

  act(() => {
    vi.advanceTimersToNextFrame();
  });
  expect(status.querySelector("span[aria-hidden='true']")?.textContent).toBe("1 of 3");

  act(() => {
    vi.advanceTimersToNextFrame();
  });
  expect(screen.getByRole("status")).toBe(status);
  expect(status.textContent).toContain("1 of 3");
  expect(status.querySelector("span[aria-hidden]")).toBeNull();

  view.rerender(
    <RunReadingHead subject="Travel" run={{ at: "b", step: 2, total: 3, skip: vi.fn(), exit: vi.fn() }} />,
  );
  const changed = screen.getByRole("status");
  expect(changed).toBe(status);
  expect(changed.textContent).toContain("2 of 3");
  expect(changed.querySelector("span[aria-hidden]")).toBeNull();
});
