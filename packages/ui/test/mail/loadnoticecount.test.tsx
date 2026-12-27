/** @vitest-environment jsdom */
import type { ComponentProps } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SyncTrigger } from "../../src/mail/Shell/SyncTrigger.js";

/**
 * A loading rail counts the mail it holds. A network issue must not silence that count in the
 * spoken description: the label and the issue first, then the count, and the share only when no
 * issue stands beside it.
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

describe("the loading count on the pull button during an outage", () => {
  it("keeps the counted mail beside the issue", () => {
    render(
      <SyncTrigger
        {...probe({
          loading: true,
          syncing: true,
          label: "Loading",
          issue: "Offline",
          counter: "3 of 6",
          percent: 50,
        })}
      />,
    );
    expect(describedText()).toBe("Loading · Offline · 3 of 6");
  });

  it("says a repeated label once, and brings the share back when the issue clears", () => {
    const { rerender } = render(
      <SyncTrigger
        {...probe({
          loading: true,
          syncing: true,
          label: "Offline",
          issue: "Offline",
          counter: "3 of 6",
          percent: 50,
        })}
      />,
    );
    expect(describedText()).toBe("Offline · 3 of 6");
    rerender(
      <SyncTrigger
        {...probe({ loading: true, syncing: true, label: "Loading", counter: "3 of 6", percent: 50 })}
      />,
    );
    expect(describedText()).toBe("Loading · 3 of 6 · 50%");
  });
});
