/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LetterViews } from "@ohmail/ui/mail";

afterEach(cleanup);

describe("LetterViews keeps the keyboard in the reader when the whole group goes away", () => {
  const onImages = vi.fn();
  const views = [{ id: "pictures", label: "Show images", onPress: onImages }];

  // The letter only offers the group when a way is there (see Letter.tsx), so the group is left out entirely.
  const group = (shown: boolean) => (shown ? <LetterViews label="View" views={views} /> : null);

  // As in the reader, the group stands inside the reading scroller.
  const reader = (shown: boolean) => (
    <div data-reading-scroll="" tabIndex={-1}>
      {group(shown)}
    </div>
  );

  it("moves the focus to the reading scroller when the group is removed", () => {
    const { container, rerender } = render(reader(true));
    const scroller = container.querySelector<HTMLElement>("[data-reading-scroll]");
    expect(scroller).toBeTruthy();
    const focus = scroller!.focus.bind(scroller);
    const focusSpy = vi.fn(focus);
    scroller!.focus = (options?: FocusOptions) => focusSpy(options);
    screen.getByRole("button", { name: "Show images" }).focus();
    rerender(reader(false));
    expect(document.activeElement).toBe(scroller);
    expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true });
    expect(onImages).not.toHaveBeenCalled();
  });

  it("leaves a focus the removal did not take from the group alone", () => {
    const outside = document.createElement("button");
    document.body.append(outside);
    try {
      const { rerender } = render(reader(true));
      screen.getByRole("button", { name: "Show images" }).focus();
      rerender(reader(true));
      outside.focus();
      rerender(reader(false));
      expect(document.activeElement).toBe(outside);
    } finally {
      outside.remove();
    }
  });
});
