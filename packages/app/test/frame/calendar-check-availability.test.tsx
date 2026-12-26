/** @vitest-environment jsdom */
/**
 * THE RAIL'S CHECK NOW: a disabled source offers no button, no shortcut and no run,
 * while the button beside it stays openable.
 */
import { type ComponentProps, type ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SyncActivity } from "../../src/frame/SyncActivity.js";
import type { SyncTrigger } from "@ohmail/ui/sync-trigger";

vi.mock("../../src/frame/sync-activity.js", async (original) => ({
  ...(await original<typeof import("../../src/frame/sync-activity.js")>()),
  useActivityTrigger: () => ({ trigger: null, open: false, close: () => undefined }),
}));

vi.mock("../../src/frame/ActivityCard.js", async () => {
  const React = await import("react");
  const { SyncTrigger: Rail } = await import("@ohmail/ui/sync-trigger");
  const toggle = vi.fn();
  function ActivityCard({
    triggerProps,
    children,
  }: {
    triggerProps: Omit<ComponentProps<typeof Rail>, "trigger" | "phone" | "title" | "open" | "toggle">;
    children?: ReactNode;
  }) {
    return React.createElement(Rail, {
      ...triggerProps,
      trigger: null,
      title: "Activity",
      phone: false,
      open: false,
      toggle,
    });
  }
  return { ActivityCard };
});

afterEach(cleanup);

describe("Check now with no calendar check available", () => {
  it("stays disabled with no shortcut and no run while the source is disabled", () => {
    const run = vi.fn();
    render(
      <SyncActivity
        source={{ label: "Check now", busy: false, moving: false, disabled: true, run, details: () => null }}
      />,
    );
    const button = screen.getByRole("button", { name: "Check now" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.getAttribute("aria-keyshortcuts")).toBeNull();
    fireEvent.click(button);
    expect(run).not.toHaveBeenCalled();
    expect((screen.getByRole("button", { name: "Activity" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("comes back with its shortcut and one run when the source is enabled", () => {
    const run = vi.fn();
    const source = {
      label: "Check now",
      busy: false,
      moving: false,
      disabled: true,
      run,
      details: () => null,
    };
    const { rerender } = render(<SyncActivity source={source} />);
    rerender(<SyncActivity source={{ ...source, disabled: false }} />);
    const button = screen.getByRole("button", { name: "Check now" }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    expect(button.getAttribute("aria-keyshortcuts")).toBe("p");
    fireEvent.click(button);
    expect(run).toHaveBeenCalledTimes(1);
  });
});
