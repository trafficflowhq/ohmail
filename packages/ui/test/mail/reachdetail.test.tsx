/** @vitest-environment jsdom */
import type { ComponentProps } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SyncTrigger } from "../../src/mail/Shell/SyncTrigger.js";

/**
 * The pull button should say how many mailboxes are unreachable: the affected label leads the
 * description, then the issue beside it.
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

describe("the reach detail on the pull button", () => {
  it("hears the affected count with the issue", () => {
    render(<SyncTrigger {...probe({ label: "2 of 3 unreachable", issue: "Sync problem" })} />);
    expect(describedText()).toBe("2 of 3 unreachable · Sync problem");
  });

  it("keeps the pending count beside the issue when there is no percent", () => {
    const { rerender } = render(<SyncTrigger {...probe()} />);
    rerender(<SyncTrigger {...probe({ label: "Check now", issue: "Offline", counter: "3" })} />);
    expect(describedText()).toBe("Offline · 3");
  });
});
