/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { AnswerSwitch } from "@ohmail/ui/calendar";

afterEach(cleanup);

describe("the keyboard's footing when Add leaves a calendar suggestion", () => {
  it("lands on Dismiss when Add leaves", () => {
    const onPressAdd = vi.fn();
    const onPressDismiss = vi.fn();
    const view = render(
      <AnswerSwitch
        label="Add"
        on="sheet"
        fit="wide"
        acts={[
          { id: "add", label: "Add", primary: true, onPress: onPressAdd },
          { id: "dismiss", label: "Dismiss", onPress: onPressDismiss },
        ]}
      />,
    );
    screen.getByRole("button", { name: "Add" }).focus();
    view.rerender(
      <AnswerSwitch
        label="Dismiss"
        on="sheet"
        fit="wide"
        acts={[{ id: "dismiss", label: "Dismiss", onPress: onPressDismiss }]}
      />,
    );
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Dismiss" }));
    expect(onPressAdd).not.toHaveBeenCalled();
    expect(onPressDismiss).not.toHaveBeenCalled();
  });

  it("keeps focus on the surviving Dismiss when Add leaves", () => {
    const onPressAdd = vi.fn();
    const onPressDismiss = vi.fn();
    const view = render(
      <AnswerSwitch
        label="Add"
        on="sheet"
        fit="wide"
        acts={[
          { id: "add", label: "Add", primary: true, onPress: onPressAdd },
          { id: "dismiss", label: "Dismiss", onPress: onPressDismiss },
        ]}
      />,
    );
    const dismiss = screen.getByRole("button", { name: "Dismiss" });
    dismiss.focus();
    view.rerender(
      <AnswerSwitch
        label="Dismiss"
        on="sheet"
        fit="wide"
        acts={[{ id: "dismiss", label: "Dismiss", onPress: onPressDismiss }]}
      />,
    );
    expect(document.activeElement).toBe(dismiss);
    expect(onPressAdd).not.toHaveBeenCalled();
    expect(onPressDismiss).not.toHaveBeenCalled();
  });
});
