/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LetterViews } from "@ohmail/ui/mail";

afterEach(cleanup);

describe("LetterViews keeps the keyboard place when a way disappears", () => {
  const onImages = vi.fn();
  const onDesign = vi.fn();
  const ways = (withImages: boolean) => [
    ...(withImages ? [{ id: "pictures", label: "Show images", onPress: onImages }] : []),
    { id: "design", label: "Show as text", onPress: onDesign },
  ];

  it("moves the focus to the way that survives when the focused one is removed", () => {
    const { rerender } = render(<LetterViews label="View" views={ways(true)} />);
    screen.getByRole("button", { name: "Show images" }).focus();
    rerender(<LetterViews label="View" views={ways(false)} />);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Show as text" }));
    expect(onImages).not.toHaveBeenCalled();
    expect(onDesign).not.toHaveBeenCalled();
  });

  it("leaves a focus the removal did not take from the group alone", () => {
    const outside = document.createElement("button");
    document.body.append(outside);
    try {
      const { rerender } = render(<LetterViews label="View" views={ways(true)} />);
      screen.getByRole("button", { name: "Show images" }).focus();
      rerender(<LetterViews label="View" views={ways(true)} />);
      outside.focus();
      rerender(<LetterViews label="View" views={ways(false)} />);
      expect(document.activeElement).toBe(outside);
    } finally {
      outside.remove();
    }
  });
});
