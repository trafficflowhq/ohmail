/** @vitest-environment jsdom */
/**
 * THE SEARCH FIELD TELLS A KEYBOARD USER WHOSE MAIL IT SEARCHES: the chip's printed label stands as the field's
 * description; with no chip there is no description at all.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { FindField } from "@ohmail/ui/base";

afterEach(cleanup);

function describedBy(box: HTMLElement): string | undefined {
  const id = box.getAttribute("aria-describedby");
  if (id === null) return undefined;
  return document.getElementById(id)?.textContent;
}

describe("the search field says whose mail it searches", () => {
  it("the textbox description names the chip's label, and follows it when it changes", () => {
    const { rerender } = render(
      <FindField
        label="Search"
        value="invoice"
        chip={{ label: "Petra", remove: "Remove Petra" }}
        placeholder="Search mail"
      />,
    );
    const box = screen.getByRole("textbox", { name: "Search" });
    expect(box.value).toBe("invoice");
    expect(describedBy(box)).toBe("Petra");
    expect(screen.getByRole("button", { name: "Remove Petra" })).toBeTruthy();

    rerender(
      <FindField
        label="Search"
        value="invoice"
        chip={{ label: "Sam", remove: "Remove Sam" }}
        placeholder="Search mail"
      />,
    );
    expect(describedBy(screen.getByRole("textbox", { name: "Search" }))).toBe("Sam");
  });

  it("with no chip the textbox carries no description and keeps its words", () => {
    const { rerender } = render(
      <FindField label="Search" value="invoice" chip={{ label: "Petra", remove: "Remove Petra" }} />,
    );
    const box = screen.getByRole("textbox", { name: "Search" });
    expect(describedBy(box)).toBe("Petra");

    rerender(<FindField label="Search" value="invoice" />);
    const without = screen.getByRole("textbox", { name: "Search" });
    expect(without.getAttribute("aria-describedby")).toBeNull();
    expect(without.value).toBe("invoice");
  });
});
