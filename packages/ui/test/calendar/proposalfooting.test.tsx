/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { AnswerSwitch } from "@ohmail/ui/calendar";

afterEach(cleanup);

const options = [
  { value: "yes", label: "Yes" },
  { value: "maybe", label: "Maybe" },
  { value: "no", label: "No" },
];

describe("the keyboard's footing when Propose a time goes away", () => {
  it("lands on the given answer when the proposal button leaves", () => {
    const onChange = vi.fn();
    const view = render(
      <AnswerSwitch
        label="Answer"
        answers={{ options, value: "maybe", onChange }}
        fit="wide"
        propose={{ label: "Propose", onPress: vi.fn() }}
      />,
    );
    screen.getByRole("button", { name: "Propose" }).focus();
    view.rerender(<AnswerSwitch label="Answer" answers={{ options, value: "maybe", onChange }} fit="wide" />);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Maybe" }));
    expect(onChange).not.toHaveBeenCalled();
  });

  it("keeps focus on a surviving answer while the proposal button returns", () => {
    const onChange = vi.fn();
    const view = render(
      <AnswerSwitch
        label="Answer"
        answers={{ options, value: "maybe", onChange }}
        fit="wide"
        propose={{ label: "Propose", onPress: vi.fn() }}
      />,
    );
    const yes = screen.getByRole("button", { name: "Yes" });
    yes.focus();
    view.rerender(<AnswerSwitch label="Answer" answers={{ options, value: "maybe", onChange }} fit="wide" />);
    view.rerender(
      <AnswerSwitch
        label="Answer"
        answers={{ options, value: "maybe", onChange }}
        fit="wide"
        propose={{ label: "Propose", onPress: vi.fn() }}
      />,
    );
    expect(document.activeElement).toBe(yes);
    expect(screen.getByRole("button", { name: "Maybe" }).getAttribute("aria-pressed")).toBe("true");
    expect(onChange).not.toHaveBeenCalled();
  });
});
