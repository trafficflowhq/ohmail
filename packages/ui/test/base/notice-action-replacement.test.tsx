/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { NoticeSlot, type SlotNotice } from "../../src/base/Feedback/NoticeSlot.js";

afterEach(cleanup);

describe("focus stays in the notice area when the front notice clears", () => {
  it("moves the place to the first button left when the front notice goes", () => {
    const onFront = vi.fn();
    const onOpen = vi.fn();
    const onRetry = vi.fn();
    const onDetails = vi.fn();
    const three: SlotNotice[] = [
      { id: "offline", rank: 1, title: "Offline", acts: [{ label: "Retry", onPress: onRetry }] },
      { id: "checking", rank: 2, title: "Checking", acts: [{ label: "Details", onPress: onDetails }] },
      { id: "update", rank: 3, title: "Update" },
    ];
    const [, checking, update] = three;
    const slot = (list: SlotNotice[]) => (
      <NoticeSlot
        place="rail"
        notices={list}
        onFront={onFront}
        open={false}
        onOpen={onOpen}
        more={{ label: "More", name: "More" }}
      />
    );
    const { rerender } = render(slot(three));
    screen.getByRole("button", { name: "Retry" }).focus();
    rerender(slot([checking, update]));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Details" }));
    expect(onRetry).not.toHaveBeenCalled();
    expect(onDetails).not.toHaveBeenCalled();
    expect(onFront).not.toHaveBeenCalled();
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("keeps the more line focused when the front notice goes and the line stays", () => {
    const onFront = vi.fn();
    const onOpen = vi.fn();
    const onRetry = vi.fn();
    const onDetails = vi.fn();
    const three: SlotNotice[] = [
      { id: "offline", rank: 1, title: "Offline", acts: [{ label: "Retry", onPress: onRetry }] },
      { id: "checking", rank: 2, title: "Checking", acts: [{ label: "Details", onPress: onDetails }] },
      { id: "update", rank: 3, title: "Update" },
    ];
    const [, checking, update] = three;
    const slot = (list: SlotNotice[]) => (
      <NoticeSlot
        place="rail"
        notices={list}
        onFront={onFront}
        open={false}
        onOpen={onOpen}
        more={{ label: "More", name: "More" }}
      />
    );
    const { rerender } = render(slot(three));
    screen.getByRole("button", { name: "More" }).focus();
    rerender(slot([checking, update]));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "More" }));
    expect(onRetry).not.toHaveBeenCalled();
    expect(onDetails).not.toHaveBeenCalled();
    expect(onFront).not.toHaveBeenCalled();
    expect(onOpen).not.toHaveBeenCalled();
  });
});
