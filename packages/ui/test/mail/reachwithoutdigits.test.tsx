/** @vitest-environment jsdom */
import type { ComponentProps } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SyncTrigger } from "../../src/mail/Shell/SyncTrigger.js";

/**
 * A label without a digit, such as a word naming the condition, must still be heard beside the
 * issue; a label that only repeats the button name adds nothing.
 */
afterEach(cleanup);

function probe(
  overrides: Partial<ComponentProps<typeof SyncTrigger>> = {},
): ComponentProps<typeof SyncTrigger> {
  return {
    trigger: null,
    action: { label: "Pull new mail", shortcut: "p", run: () => {} },
    phone: false,
    label: "Pull new mail",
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
  const button = screen.getByRole("button", { name: "Pull new mail" });
  const id = button.getAttribute("aria-describedby");
  expect(id).toBeTruthy();
  return id ? (document.getElementById(id)?.textContent ?? null) : null;
}

describe("the reach detail without digits", () => {
  it("hears a digit-free condition label with the issue", () => {
    render(<SyncTrigger {...probe({ label: "Unreachable", issue: "A mailbox could not sync." })} />);
    expect(describedText()).toBe("Unreachable · A mailbox could not sync.");
  });

  it("drops a label that repeats the button name and keeps one word once", () => {
    const { rerender } = render(
      <SyncTrigger {...probe({ label: "Unreachable", issue: "A mailbox could not sync." })} />,
    );
    expect(describedText()).toBe("Unreachable · A mailbox could not sync.");
    rerender(<SyncTrigger {...probe({ label: "Pull new mail", issue: "Offline" })} />);
    expect(describedText()).toBe("Offline");
    rerender(<SyncTrigger {...probe({ label: "Offline", issue: "Offline" })} />);
    expect(describedText()).toBe("Offline");
  });
});
