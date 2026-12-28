/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { NoticeSlot, type SlotNotice } from "../../src/base/Feedback/NoticeSlot.js";

afterEach(cleanup);

describe("a plain notice keeps the key when the last notice behind it clears", () => {
  it("lands focus on the surviving card when no button is left", () => {
    const onFront = vi.fn();
    const onOpen = vi.fn();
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
    const { rerender } = render(
      slot([
        { id: "offline", rank: 1, title: "Offline" },
        { id: "slow", rank: 2, title: "Slow" },
      ]),
    );
    screen.getByRole("button", { name: "More" }).focus();
    rerender(slot([{ id: "offline", rank: 1, title: "Offline" }]));
    const status = screen.getByRole("status");
    expect(status.getAttribute("tabindex")).toBe("-1");
    expect(document.activeElement).toBe(status);
    expect(onFront).not.toHaveBeenCalled();
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("lands focus on the meter when the survivor still runs", () => {
    const onFront = vi.fn();
    const onOpen = vi.fn();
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
    const { rerender } = render(
      slot([
        { id: "offline", rank: 1, title: "Offline", progressPercent: null },
        { id: "slow", rank: 2, title: "Slow" },
      ]),
    );
    screen.getByRole("button", { name: "More" }).focus();
    rerender(slot([{ id: "offline", rank: 1, title: "Offline", progressPercent: null }]));
    const meter = screen.getByRole("progressbar");
    expect(meter.getAttribute("tabindex")).toBe("-1");
    expect(document.activeElement).toBe(meter);
    expect(onFront).not.toHaveBeenCalled();
    expect(onOpen).not.toHaveBeenCalled();
  });
});
