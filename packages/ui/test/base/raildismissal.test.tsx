/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { createPortal } from "react-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NoticeSlot, type SlotNotice } from "../../src/base/Feedback/NoticeSlot.js";
import { portalRenderer } from "../../src/base/Overlays/portal-renderer.js";

afterEach(cleanup);

const RECONNECT: SlotNotice = { id: "reconnect", rank: 0, title: "Reconnect" };
const SLOW: SlotNotice = { id: "slow", rank: 1, title: "Slow" };

function slot(notices: readonly SlotNotice[], open: boolean) {
  return (
    <portalRenderer.Provider value={createPortal}>
      <div data-menus-leave="">
        <NoticeSlot
          place="rail"
          notices={notices}
          onFront={() => {}}
          open={open}
          onOpen={() => {}}
          more={{ label: "2 more", name: "More" }}
        />
      </div>
    </portalRenderer.Provider>
  );
}

describe("the rail's slot when the last queued notice clears", () => {
  it("puts the keys on Retry when the queued notice with the open menu goes away", () => {
    const onRetry = vi.fn();
    const reconnect: SlotNotice = { ...RECONNECT, acts: [{ label: "Retry", onPress: onRetry }] };
    const { container, rerender } = render(slot([reconnect, SLOW], false));
    screen.getByRole("button", { name: "More" }).focus();
    rerender(slot([reconnect, SLOW], true));
    const slow = screen.getByRole("menuitem", { name: "Slow" });
    expect(document.activeElement).toBe(slow);
    expect(container.contains(slow)).toBe(false);
    rerender(slot([reconnect], false));
    const retry = screen.getByRole("button", { name: "Retry" });
    expect(document.activeElement).toBe(retry);
    expect(onRetry).not.toHaveBeenCalled();
  });

  it("leaves the keys on More when the menu closes with every notice still there", () => {
    const notices = [RECONNECT, SLOW];
    const { rerender } = render(slot(notices, false));
    screen.getByRole("button", { name: "More" }).focus();
    rerender(slot(notices, true));
    expect(screen.getByRole("menuitem", { name: "Slow" })).toBeTruthy();
    rerender(slot(notices, false));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "More" }));
  });
});
