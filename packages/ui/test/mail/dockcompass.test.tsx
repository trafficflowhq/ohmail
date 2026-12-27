/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Dock, type DockPlace } from "../../src/mail/Shell/Dock.js";

afterEach(() => {
  cleanup();
});

describe("Dock compass", () => {
  /* The three places in the rail's order; only one of them stands as the current place. */
  const list = (currentId: string): DockPlace[] =>
    [
      ["news", "News"],
      ["history", "History"],
      ["receipts", "Receipts"],
    ].map(([id, label]) => ({ id, label, icon: "news" as const, current: id === currentId }));

  const view = (currentId: string, shown: number) => (
    <Dock
      label="Places"
      floor={1}
      upright
      shown={shown}
      places={list(currentId)}
      more={{ label: "More", drawer: true }}
    />
  );

  it("names the folded current place beside More, and drops the name when it stands", () => {
    const { rerender } = render(view("history", 1));
    expect(
      screen.getByRole("button", { name: "More", current: "page", description: "History" }),
    ).toBeTruthy();

    rerender(view("receipts", 1));
    expect(
      screen.getByRole("button", { name: "More", current: "page", description: "Receipts" }),
    ).toBeTruthy();

    rerender(view("receipts", 3));
    expect(screen.getByRole("button", { name: "Receipts", current: "page" })).toBeTruthy();
    const more = screen.getByRole("button", { name: "More" });
    expect(more.getAttribute("aria-current")).toBeNull();
    expect(more.hasAttribute("aria-describedby")).toBe(false);
  });
});
