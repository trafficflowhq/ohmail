/** @vitest-environment jsdom */
/**
 * The filed threshold note is the switch's own description: a screen reader focused on the switch hears what the
 * page shows under it, and there is only one copy of the sentence.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { WrittenSwitch } from "../../src/settings/screener/written.js";

afterEach(cleanup);

const NOTE = "Only Screen out and Spam, at 90% or more.";

describe("the filed threshold note is read as the switch's description", () => {
  it("names the switch with the note as its description while the page shows the note once", () => {
    const set = vi.fn(async () => {});
    render(<WrittenSwitch label="Suggestions" on={false} failed="Failed" note={NOTE} set={set} />);
    const control = screen.getByRole("switch", { name: "Suggestions", description: NOTE });
    expect(control.getAttribute("aria-checked")).toBe("false");
    expect(screen.getAllByText(NOTE)).toHaveLength(1);
  });

  it("without a note the switch carries no description and no note text appears", () => {
    const set = vi.fn(async () => {});
    const view = render(
      <WrittenSwitch label="Suggestions" on={false} failed="Failed" note={null} set={set} />,
    );
    const control = screen.getByRole("switch", { name: "Suggestions" });
    expect(control.getAttribute("aria-describedby")).toBeNull();
    expect(screen.queryByText(NOTE)).toBeNull();
    view.rerender(<WrittenSwitch label="Suggestions" on={false} failed="Failed" note={NOTE} set={set} />);
    expect(screen.getByRole("switch", { name: "Suggestions", description: NOTE })).toBeTruthy();
  });
});
