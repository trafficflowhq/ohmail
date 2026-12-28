/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { QuestionBeforeAct } from "@ohmail/ui/calendar";

afterEach(cleanup);

const at = { x: 400, y: 300 };

describe("the question's description", () => {
  it("the visible explanation is the dialog's description", () => {
    render(
      <QuestionBeforeAct
        open
        onClose={vi.fn()}
        anchor={at}
        question="Move to Friday"
        cancel="Cancel"
        scopes={[{ id: "occurrence", label: "This event", onPress: vi.fn() }]}
        follows="Every Monday, 4 times"
      />,
    );
    const dialog = screen.getByRole("dialog", { name: "Move to Friday" });
    const describedBy = dialog.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    const para = document.getElementById(describedBy as string);
    expect(para).not.toBeNull();
    expect(para?.textContent).toBe("Every Monday, 4 times");
  });

  it("without an explanation the dialog keeps its name and has no description", () => {
    const view = (follows?: string) =>
      render(
        <QuestionBeforeAct
          open
          onClose={vi.fn()}
          anchor={at}
          question="Move to Friday"
          cancel="Cancel"
          scopes={[{ id: "occurrence", label: "This event", onPress: vi.fn() }]}
          follows={follows}
        />,
      );
    const first = view("Every Monday, 4 times");
    expect(screen.getByRole("dialog", { name: "Move to Friday" })).toBeTruthy();
    first.unmount();
    view();
    const dialog = screen.getByRole("dialog", { name: "Move to Friday" });
    expect(dialog.getAttribute("aria-describedby")).toBeNull();
  });
});
