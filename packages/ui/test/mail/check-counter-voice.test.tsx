/** @vitest-environment jsdom */
import type { ComponentProps } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SyncTrigger } from "../../src/mail/Shell/SyncTrigger.js";

/**
 * A pending count with no progress to show is still worth hearing: the pull button carries the count,
 * or the issue beside the count, as its spoken description.
 */
afterEach(cleanup);

function probe(
  overrides: Partial<ComponentProps<typeof SyncTrigger>> = {},
): ComponentProps<typeof SyncTrigger> {
  return {
    trigger: null,
    action: { label: "Check now", shortcut: "p", run: () => {} },
    phone: false,
    label: "Check now",
    title: "Activity",
    loading: false,
    busy: false,
    syncing: false,
    percent: null,
    open: false,
    toggle: () => {},
    ...overrides,
  };
}

function describedText(): string | null {
  const button = screen.getByRole("button", { name: "Check now" });
  const id = button.getAttribute("aria-describedby");
  expect(id).toBeTruthy();
  return id ? (document.getElementById(id)?.textContent ?? null) : null;
}

describe("the pending count on the pull button", () => {
  it("is said as the description, and the issue joins it in front", () => {
    const { rerender } = render(<SyncTrigger {...probe({ counter: "3" })} />);
    expect(describedText()).toBe("3");
    rerender(<SyncTrigger {...probe({ counter: "3", issue: "Offline" })} />);
    expect(describedText()).toBe("Offline · 3");
  });

  it("leaves the loading progress description as it was", () => {
    render(<SyncTrigger {...probe({ loading: true, label: "Loading", counter: "3 of 6", percent: 50 })} />);
    expect(describedText()).toBe("Loading · 3 of 6 · 50%");
  });
});
