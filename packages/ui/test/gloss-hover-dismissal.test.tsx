/** @vitest-environment jsdom */
/**
 * A hover-opened explanation closes on Escape even when focus is elsewhere: the card was
 * opened by the mouse, so the key must reach the gloss, not only the focused control.
 */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { Gloss } from "../src/primitives/Gloss.js";

afterEach(cleanup);

const SENTENCE = "Why";
const CAPTION = "Tracker blocked";

/** jsdom has no PointerEvent, so a mouse event carries its pointerType by hand. */
function pointerOver(node: HTMLElement): void {
  const e = new window.MouseEvent("pointerover", { bubbles: true, cancelable: true });
  Object.defineProperty(e, "pointerType", { value: "mouse" });
  fireEvent(node, e);
}

describe("Gloss — Escape closes a hover-opened explanation", () => {
  it("from the body, Escape closes the card and a second Escape is untouched", () => {
    const { getByRole } = render(
      <>
        <input />
        <Gloss caption={CAPTION} text={SENTENCE} />
      </>,
    );
    const btn = getByRole("button");
    pointerOver(btn);
    expect(btn.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(document.body);
    expect(fireEvent.keyDown(document.body, { key: "Escape" })).toBe(false);
    expect(btn.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(document.body);
    expect(fireEvent.keyDown(document.body, { key: "Escape" })).toBe(true);
  });

  it("Escape on another control leaves the card open", () => {
    const { getByRole, getByLabelText } = render(
      <>
        <label>
          To
          <input />
        </label>
        <Gloss caption={CAPTION} text={SENTENCE} />
      </>,
    );
    const btn = getByRole("button");
    const input = getByLabelText("To");
    input.focus();
    expect(document.activeElement).toBe(input);
    pointerOver(btn);
    expect(btn.getAttribute("aria-expanded")).toBe("true");
    expect(fireEvent.keyDown(input, { key: "Escape" })).toBe(true);
    expect(btn.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(input);
  });
});
