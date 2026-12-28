/** @vitest-environment jsdom */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { HourSaid } from "../../src/calendar/HourField.js";

/**
 * The refusal line under the hour mounts with its words already there: they are drawn at once but kept from a
 * screen reader for two frames, then given, so a live reader hears the arrival instead of missing it.
 */

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("the refused hour line says its words on arrival, not from the first paint", () => {
  vi.useFakeTimers();
  const view = render(
    <HourSaid id="why" refused>
      Invalid time
    </HourSaid>,
  );
  const status = screen.getByRole("status");
  expect(status.getAttribute("id")).toBe("why");
  expect(status.textContent).toContain("Invalid time");
  const held = status.querySelector("span[aria-hidden='true']");
  expect(held?.textContent).toBe("Invalid time");

  act(() => {
    vi.advanceTimersToNextFrame();
  });
  expect(status.querySelector("span[aria-hidden='true']")?.textContent).toBe("Invalid time");

  act(() => {
    vi.advanceTimersToNextFrame();
  });
  expect(screen.getByRole("status")).toBe(status);
  expect(status.textContent).toContain("Invalid time");
  expect(status.querySelector("span[aria-hidden]")).toBeNull();

  view.rerender(
    <HourSaid id="why" refused>
      Pick a readable hour
    </HourSaid>,
  );
  const changed = screen.getByRole("status");
  expect(changed).toBe(status);
  expect(changed.textContent).toContain("Pick a readable hour");
  expect(changed.querySelector("span[aria-hidden]")).toBeNull();
});
