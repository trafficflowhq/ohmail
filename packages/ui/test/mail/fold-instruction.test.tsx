/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Message } from "../../src/mail/index.js";

afterEach(cleanup);

const folded = {
  open: false,
  word: "Expand",
  description: "Press Enter on its row to open this message",
  incomplete: true,
};

describe("a folded article keeps its keyboard instruction for every reader", () => {
  it("the folded sheet is described without aria-description, and Expand keeps its subject", () => {
    render(
      <Message head={null} subject="Trains" clip={folded}>
        Letter
      </Message>,
    );
    const sheet = screen.getByRole("article");
    expect(sheet.hasAttribute("aria-description")).toBe(true);
    sheet.removeAttribute("aria-description");
    expect(
      screen.getByRole("article", { description: "Press Enter on its row to open this message" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Expand", description: "Trains" })).toBeTruthy();
  });

  it("an opened sheet carries no instruction and no hidden leftover", () => {
    const { rerender } = render(
      <Message head={null} subject="Trains" clip={folded}>
        Letter
      </Message>,
    );
    rerender(
      <Message head={null} subject="Trains" clip={{ ...folded, open: true, word: "Collapse" }}>
        Letter
      </Message>,
    );
    const sheet = screen.getByRole("article");
    expect(sheet.hasAttribute("aria-description")).toBe(false);
    expect(sheet.hasAttribute("aria-describedby")).toBe(false);
    expect(screen.queryByText("Press Enter on its row to open this message")).toBeNull();
    expect(screen.getByRole("button", { name: "Collapse" })).toBeTruthy();
  });
});
