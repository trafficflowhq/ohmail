/** @vitest-environment jsdom */
/**
 * The pull key in the activity menu answers a plain press only: not with Shift held, and not from the input
 * method's own key handling (keyCode 229). A bare uppercase P still counts as the key.
 */
import { cleanup, fireEvent, render } from "@testing-library/react";
import type { KeyboardEvent, ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ActivityCard } from "../../src/frame/ActivityCard.js";

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ plan: { device: "desktop", pointer: "fine" } }),
}));
vi.mock("../../src/text/index.js", () => ({ useText: () => (key: string) => key }));
vi.mock("../../src/frame/SyncFooter.js", () => ({ SyncFooter: () => null }));
vi.mock("@ohmail/ui/sync-trigger", () => ({ SyncTrigger: () => null }));
vi.mock("@ohmail/ui/base", () => ({
  Menu: ({
    children,
    onKey,
  }: {
    children?: ReactNode;
    onKey?: (event: KeyboardEvent<HTMLDivElement>) => void;
  }) => (
    <div data-testid="activity-menu" onKeyDown={onKey}>
      {children}
    </div>
  ),
  MenuItem: () => null,
  isComposingKey: (event: { isComposing?: boolean; keyCode?: number }) =>
    event.isComposing === true || event.keyCode === 229,
}));

function renderCard(run: () => void) {
  const control = {
    open: true,
    at: null,
    trigger: { current: null },
    close: vi.fn(),
    toggle: vi.fn(),
  };
  return render(
    <ActivityCard
      control={control as never}
      header
      fromMenu
      run={run}
      triggerProps={{} as never}
      footer={{} as never}
    >
      {null}
    </ActivityCard>,
  );
}

afterEach(cleanup);

describe("the pull key in the activity menu", () => {
  it("holds back the press with Shift and the one the input method reports", () => {
    const run = vi.fn();
    const menu = renderCard(run);
    const div = menu.getByTestId("activity-menu");
    // A press that starts nothing comes back unprevented.
    expect(fireEvent.keyDown(div, { key: "p", shiftKey: true })).toBe(true);
    expect(fireEvent.keyDown(div, { key: "p", keyCode: 229 })).toBe(true);
    expect(run).not.toHaveBeenCalled();
  });

  it("takes an uppercase P without Shift and a plain press alike", () => {
    const run = vi.fn();
    const menu = renderCard(run);
    const div = menu.getByTestId("activity-menu");
    expect(fireEvent.keyDown(div, { key: "P" })).toBe(false);
    expect(run).toHaveBeenCalledTimes(1);
    expect(fireEvent.keyDown(div, { key: "p" })).toBe(false);
    expect(run).toHaveBeenCalledTimes(2);
  });
});
