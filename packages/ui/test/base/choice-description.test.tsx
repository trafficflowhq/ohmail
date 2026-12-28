/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { Slot } from "../../src/base/Primitives/Slot.js";

afterEach(cleanup);

describe("a chosen date and an account are heard when aria-description is skipped", () => {
  it("hears a labelled slot with popup null and its description", () => {
    render(
      <Slot popup={null} description="Fri 20 Nov">
        From
      </Slot>,
    );
    const button = screen.getByRole("button", { name: "From", description: "Fri 20 Nov" });
    expect(button.textContent).toBe("From");
  });

  it("hears a slot without a label and its description", () => {
    render(<Slot description="Oak">Work</Slot>);
    const button = screen.getByRole("button", { name: "Work", description: "Oak" });
    expect(button.textContent).toBe("Work");
  });

  it("uses the existing description sentence and adds no hidden node", () => {
    render(
      <>
        <span id="note">Existing</span>
        <Slot description="Oak" describedBy="note">
          Work
        </Slot>
      </>,
    );
    const button = screen.getByRole("button", { name: "Work", description: "Existing" });
    expect(button.getAttribute("aria-describedby")).toBe("note");
    expect(document.querySelectorAll("[hidden]")).toHaveLength(0);
  });

  it("leaves a bare slot without a describedby or a hidden sibling", () => {
    render(<Slot>Plain</Slot>);
    const button = screen.getByRole("button", { name: "Plain" });
    expect(button.getAttribute("aria-describedby")).toBeNull();
    expect(document.querySelectorAll("[hidden]")).toHaveLength(0);
  });
});
