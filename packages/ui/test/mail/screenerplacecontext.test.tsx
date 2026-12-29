/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { RowPlaceFace } from "../../src/mail/Lists/row-place.js";

afterEach(cleanup);

const choose = { label: "Choose a place" };

describe("RowPlaceFace status description", () => {
  it("gives each row its own description of the status word", () => {
    const { container } = render(
      <div>
        <RowPlaceFace place={{ word: "No suggestion", choose }} />
        <RowPlaceFace place={{ word: "Spam", choose }} />
        <RowPlaceFace place={{ word: "No suggestion", choose }} room />
      </div>,
    );
    const buttons = screen.getAllByRole("button", { name: "Choose a place" });
    expect(buttons).toHaveLength(2);
    const descriptions = buttons.map((button) => button.getAttribute("aria-describedby"));
    expect(descriptions[0]).not.toBeNull();
    expect(descriptions[1]).not.toBeNull();
    expect(descriptions[0]).not.toBe(descriptions[1]);
    for (const [index, id] of descriptions.entries()) {
      const matching = container.querySelectorAll(`[id="${id}"]`);
      expect(matching).toHaveLength(1);
      expect(matching[0].textContent).toBe(index === 0 ? "No suggestion" : "Spam");
    }
  });

  it("stays without a description where the word is the label or empty", () => {
    const { rerender } = render(
      <RowPlaceFace place={{ word: "AI: not sure", choose: { label: "AI: not sure" } }} />,
    );
    expect(screen.getByRole("button", { name: "AI: not sure" }).hasAttribute("aria-describedby")).toBe(false);
    rerender(<RowPlaceFace place={{ word: "", choose }} />);
    expect(screen.getByRole("button", { name: "Choose a place" }).hasAttribute("aria-describedby")).toBe(
      false,
    );
  });
});
