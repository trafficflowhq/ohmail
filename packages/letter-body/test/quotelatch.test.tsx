/** @vitest-environment jsdom */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { BodyText, type BodyNode, type RichFold } from "../src/BodyText";

/**
 * THE BUTTON'S aria-controls NAMES AN ELEMENT AT ALL TIMES — the controlled region stays in the
 * tree while the history is folded, hidden and empty, so the link between button and region is
 * never dangling, and opening and folding reuse that one element.
 */
afterEach(cleanup);

const para = (text: string): BodyNode => ({ kind: "rich", attribution: false, spacing: "paragraph", children: [{ kind: "text", text }] });

const fold: RichFold = { at: "trailing", before: [para("Now")], history: [para("Then")], after: [] };

function mount() {
  const { container } = render(<BodyText text="" rich={[para("Now")]} richHistory={fold} />);
  const button = container.querySelector("button")!;
  const controls = button.getAttribute("aria-controls")!;
  return { container, button, controls, target: document.getElementById(controls) };
}

describe("the folded history keeps the button's region latched", () => {
  it("names a hidden empty region on first render, while the history is folded", () => {
    const { container, button, target } = mount();
    expect(target, "aria-controls names an element on first render").not.toBeNull();
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(target!.hidden).toBe(true);
    expect(target!.classList.contains("msg-history")).toBe(false);
    expect(target!.textContent).toBe("");
    expect(container.querySelector(".msg-history")).toBeNull();
  });

  it("opens into the same region and folds back into that one hidden and empty", () => {
    const { container, button, controls, target } = mount();
    button.focus();
    fireEvent.click(button);
    const opened = document.getElementById(controls);
    expect(opened, "the open state fills the same region").toBe(target);
    expect(opened!.hidden).toBe(false);
    expect(opened!.classList.contains("msg-history")).toBe(true);
    expect(opened!.textContent).toContain("Then");
    expect(button.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(button);
    const folded = document.getElementById(controls);
    expect(folded, "folding returns to the same region").toBe(target);
    expect(folded!.hidden).toBe(true);
    expect(folded!.textContent).toBe("");
    expect(container.textContent).not.toContain("Then");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement, "focus stays on the button").toBe(button);
  });
});