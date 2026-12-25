/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { CalendarHead } from "../../src/calendar/index.js";

afterEach(cleanup);

const week = { word: "Week", short: "W", number: 47, label: "Week 47" };

describe("the week badge's voice", () => {
  it("names the static week badge whole, so the hidden long word is still heard", () => {
    const { container } = render(<CalendarHead title="November" hot={false} week={week} />);
    expect(screen.getByRole("img", { name: "Week 47" }).textContent).toContain("47");
    expect(container.querySelectorAll("[role='img']").length).toBe(1);
  });

  it("keeps the interactive week a button that reaches the app, not an image", () => {
    const onPress = vi.fn();
    const { container } = render(<CalendarHead title="November" hot={false} week={{ ...week, onPress }} />);
    expect(container.querySelector("[role='img']")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Week 47" }));
    expect(onPress).toHaveBeenCalledTimes(1);
  });
});
