/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Dialog } from "../../src/base/index.js";

afterEach(cleanup);

describe("the dialog line guides when the chooser opens", () => {
  it("describes the dialog with the instruction, and the static line stays out of any live region", () => {
    render(
      <Dialog
        open
        product="cal"
        title="Choose an event"
        onClose={() => {}}
        cancel={{ label: "Close" }}
        line="Choose which event to propose. Nothing is saved until you add it."
      >
        <li role="listitem">Cedar one</li>
      </Dialog>,
    );
    const box = screen.getByRole("dialog", { name: "Choose an event" });
    const described = box.getAttribute("aria-describedby");
    expect(described).not.toBeNull();
    expect(document.getElementById(described!).textContent).toBe(
      "Choose which event to propose. Nothing is saved until you add it.",
    );
    expect(document.querySelector('[role="status"]')).toBeNull();
  });

  it("still announces the line as a live status when asked", () => {
    const draw = (announceLine: boolean) => (
      <Dialog
        open
        product="cal"
        title="Choose an event"
        onClose={() => {}}
        cancel={{ label: "Close" }}
        line="Two events"
        announceLine={announceLine}
      >
        <li role="listitem">Cedar one</li>
      </Dialog>
    );
    const { rerender } = render(draw(false));
    rerender(draw(true));
    const box = screen.getByRole("dialog", { name: "Choose an event" });
    expect(document.getElementById(box.getAttribute("aria-describedby")!).textContent).toBe("Two events");
    const status = screen.getByRole("status");
    expect(status.textContent).toBe("Two events");
  });
});
