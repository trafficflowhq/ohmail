/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LetterViews } from "../../src/mail/index.js";

afterEach(cleanup);

describe("the ways to see a letter say what they do", () => {
  const colours = "Show this message in its original colours";
  const layout = "Show this message with the sender's own formatting";

  it("describes each way by its whole sentence, not only its short name", () => {
    const onAdapt = vi.fn();
    const onDesign = vi.fn();
    const views = [
      { id: "adapt", label: "Original", title: colours, onPress: onAdapt },
      { id: "design", label: "Show original", title: layout, onPress: onDesign },
    ];
    render(<LetterViews label="Views" views={views} />);
    const adapt = screen.getByRole("button", { name: "Original", description: colours });
    const design = screen.getByRole("button", { name: "Show original", description: layout });
    fireEvent.click(adapt);
    fireEvent.click(design);
    expect(onAdapt).toHaveBeenCalledTimes(1);
    expect(onDesign).toHaveBeenCalledTimes(1);
  });

  it("says nothing more where the way has no sentence of its own", () => {
    const onImages = vi.fn();
    const { rerender } = render(
      <LetterViews
        label="Views"
        views={[
          { id: "adapt", label: "Original", title: colours },
          { id: "pictures", label: "Show images", icon: "image", onPress: onImages },
        ]}
      />,
    );
    rerender(
      <LetterViews
        label="Views"
        views={[{ id: "pictures", label: "Show images", icon: "image", onPress: onImages }]}
      />,
    );
    const pictures = screen.getByRole("button", { name: "Show images" });
    expect(pictures.getAttribute("aria-describedby")).toBeNull();
    fireEvent.click(pictures);
    expect(onImages).toHaveBeenCalledTimes(1);
  });
});
