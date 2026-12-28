/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { BodyText } from "../src/BodyText";

/**
 * Quoted passages must be exposed to screen readers: each quotation level is an element with
 * role="blockquote", nested per depth, so the boundary between the reply and the quotation is
 * announced. No spoken strings are added.
 */

afterEach(cleanup);

const quoteRoles = (container: HTMLElement): HTMLElement[] =>
  Array.from(container.querySelectorAll('[role="blockquote"]'));

describe("quoted passages carry a blockquote role", () => {
  it("nests one blockquote per depth around the quoted runs", () => {
    const { container } = render(<BodyText text={"> Red\n>> Blue\nYes"} />);
    const levels = quoteRoles(container);
    expect(levels).toHaveLength(2);
    expect(levels[0]!.getAttribute("data-quote-depth")).toBe("1");
    expect(levels[1]!.getAttribute("data-quote-depth")).toBe("2");
    expect(levels[0]!.contains(levels[1]!)).toBe(true);
    expect(levels[0]!.textContent).toContain("Red");
    expect(levels[1]!.textContent).toContain("Blue");
    expect(levels[0]!.textContent).not.toContain("Yes");
    expect(levels[1]!.textContent).not.toContain("Yes");
    const outside = Array.from(container.querySelectorAll(".msg-p")).filter(
      (p) => !p.closest('[role="blockquote"]')
    );
    expect(outside.map((p) => p.textContent).join("\n")).toContain("Yes");
  });

  it("draws no quotation role when the letter is plain prose", () => {
    const { container, rerender } = render(<BodyText text="> Red\n>> Blue\nYes" />);
    rerender(<BodyText text="Yes" />);
    expect(container.querySelector(".msg-p")?.textContent).toContain("Yes");
    expect(quoteRoles(container)).toHaveLength(0);
  });
});