/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { AgendaRow } from "@ohmail/ui/calendar";

afterEach(cleanup);

const say = () => {};

function row(description?: string) {
  return (
    <AgendaRow
      mark={{ kind: "outlined" }}
      title="Visit"
      time="10:00"
      waits
      listing={{ position: 1, total: 1, stop: true, select: say, description }}
    />
  );
}

describe("the agenda row's description survives a reader without aria-description", () => {
  it("refers the button to a hidden node carrying the same words", () => {
    render(row("to answer · Not saved"));
    const button = screen.getByRole("button", { name: "Visit 10:00" });
    expect(button.getAttribute("aria-description")).toBe("to answer · Not saved");
    // A reader that has no aria-description sees only what the node keeps for it.
    button.removeAttribute("aria-description");
    expect(screen.getByRole("button", { description: "to answer · Not saved" })).toBe(button);
  });

  it("takes the reference and its hidden words away when the description goes", () => {
    const { rerender } = render(row("to answer · Not saved"));
    const button = screen.getByRole("button", { name: "Visit 10:00" });
    rerender(row(undefined));
    expect(button.getAttribute("aria-describedby")).toBeNull();
    expect(screen.queryByText("to answer · Not saved")).toBeNull();
  });
});
