/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { NoticeSlot, type SlotNotice } from "../../src/base/Feedback/NoticeSlot.js";

afterEach(cleanup);

function downloading(percent: number | null): SlotNotice {
  return { id: "download", rank: 1, title: "Loading", compact: "split", progressPercent: percent };
}

describe("the download keeps the place when the last other notice clears", () => {
  it("lands focus on the running card when the more line goes and no button is left", () => {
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
    const { rerender } = render(slot([downloading(25), { id: "checking", rank: 2, title: "Checking" }]));
    screen.getByRole("button", { name: "More" }).focus();
    rerender(slot([downloading(25)]));
    const status = screen.getByRole("status");
    expect(status.getAttribute("tabindex")).toBe("-1");
    expect(document.activeElement).toBe(status);
    expect(onFront).not.toHaveBeenCalled();
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("lands focus on the meter when the running notice has no known total", () => {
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
        { id: "download", rank: 1, title: "Loading", progressPercent: null },
        { id: "checking", rank: 2, title: "Checking" },
      ]),
    );
    screen.getByRole("button", { name: "More" }).focus();
    rerender(slot([{ id: "download", rank: 1, title: "Loading", progressPercent: null }]));
    const meter = screen.getByRole("progressbar");
    expect(meter.getAttribute("tabindex")).toBe("-1");
    expect(document.activeElement).toBe(meter);
    expect(onFront).not.toHaveBeenCalled();
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("keeps the same more button when another notice still stands behind it", () => {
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
    const list: SlotNotice[] = [
      downloading(25),
      { id: "checking", rank: 2, title: "Checking" },
      { id: "offline", rank: 3, title: "Offline" },
    ];
    const { rerender } = render(slot(list));
    const before = screen.getByRole("button", { name: "More" });
    before.focus();
    rerender(slot([list[0]!, list[1]!]));
    const after = screen.getByRole("button", { name: "More" });
    expect(after).toBe(before);
    expect(document.activeElement).toBe(before);
    expect(onFront).not.toHaveBeenCalled();
    expect(onOpen).not.toHaveBeenCalled();
  });
});
