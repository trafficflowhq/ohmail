/** @vitest-environment jsdom */
import type { ComponentProps } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SyncTrigger } from "../../src/mail/Shell/SyncTrigger.js";

/**
 * A label that only repeats the issue must be said once in the pull button's tip, not twice.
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

function tipOfPullButton(): string | null {
  const button = screen.getByRole("button", { name: "Pull new mail" });
  return button.getAttribute("data-tip");
}

describe("the sync tip says the issue once", () => {
  it("says the English reach tip once when the label repeats the issue", () => {
    const text = "Can’t reach ohmail";
    render(<SyncTrigger {...probe({ label: text, issue: text })} />);
    expect(tipOfPullButton()).toBe(text);
  });

  it("says the German reach tip once when the label repeats the issue", () => {
    const text = "ohmail nicht erreichbar";
    render(<SyncTrigger {...probe({ label: text, issue: text })} />);
    expect(tipOfPullButton()).toBe(text);
  });

  it("keeps a label and a different issue side by side", () => {
    render(<SyncTrigger {...probe({ label: "Unreachable", issue: "A mailbox could not sync." })} />);
    expect(tipOfPullButton()).toBe("Unreachable · A mailbox could not sync.");
  });
});
