/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ViewSwitch } from "../../src/calendar/Shell/ViewSwitch.js";
import { NoticeSlot, type SlotNotice } from "../../src/base/Feedback/NoticeSlot.js";

afterEach(cleanup);

const VIEWS = [
  { value: "day", label: "Day" },
  { value: "week", label: "Week" },
];

describe("focus kept when a control changes shape", () => {
  it("keeps the view's place on the switch when it folds and widens again", () => {
    const onOpen = vi.fn();
    const onChange = vi.fn();
    const wide = <ViewSwitch label="View" views={VIEWS} value="week" onChange={onChange} onOpen={onOpen} />;
    const { rerender } = render(wide);
    screen.getByRole("button", { name: "Week" }).focus();
    rerender(
      <ViewSwitch label="View" views={VIEWS} value="week" compact onOpen={onOpen} onChange={onChange} />,
    );
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Week" }));
    rerender(wide);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Week" }));
    expect(onOpen).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("moves the place to a remaining notice's button when the more line goes away", () => {
    const onFront = vi.fn();
    const onOpen = vi.fn();
    const onRetry = vi.fn();
    const both: SlotNotice[] = [
      { id: "offline", rank: 1, title: "Offline", acts: [{ label: "Retry", onPress: onRetry }] },
      { id: "checking", rank: 2, title: "Checking" },
    ];
    const [offline] = both;
    const slot = (list: SlotNotice[]) => (
      <NoticeSlot
        place="rail"
        notices={list}
        onFront={onFront}
        open={false}
        onOpen={onOpen}
        more={{ label: "One more", name: "One more" }}
      />
    );
    const { rerender } = render(slot(both));
    screen.getByRole("button", { name: "One more" }).focus();
    rerender(slot([offline!]));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Retry" }));
    expect(onFront).not.toHaveBeenCalled();
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("leaves an input beside the switch focused when it folds", () => {
    const { rerender } = render(
      <div>
        <ViewSwitch label="View" views={VIEWS} value="week" />
        <input aria-label="Beside" />
      </div>,
    );
    screen.getByLabelText("Beside").focus();
    rerender(
      <div>
        <ViewSwitch label="View" views={VIEWS} value="week" compact />
        <input aria-label="Beside" />
      </div>,
    );
    expect(document.activeElement).toBe(screen.getByLabelText("Beside"));
  });
});
