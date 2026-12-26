/** @vitest-environment jsdom */
/**
 * A keyboard explanation stays open when the mouse passes over and away: while the trigger
 * holds focus, a pointer leave must not close what focus opened. An unfocused hover still
 * opens on enter and closes on leave.
 */
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { Gloss } from "../src/primitives/Gloss.js";

afterEach(cleanup);

const SENTENCE = "Why this mailbox stays tidy: rules, screening and your own folders.";

/** jsdom has no PointerEvent, so a mouse event carries its pointerType by hand. */
function pointer(type: string, node: HTMLElement): void {
  const e = new window.MouseEvent(type, { bubbles: true, cancelable: true });
  Object.defineProperty(e, "pointerType", { value: "mouse" });
  fireEvent(node, e);
}

describe("Gloss — focus survives a mouse pass", () => {
  it("hover then unhover while focused keeps it open; Escape closes without moving focus", () => {
    const { getByRole } = render(<Gloss text={SENTENCE} placement="chip" />);
    const btn = getByRole("button", { name: SENTENCE });
    act(() => btn.focus());
    expect(document.activeElement).toBe(btn);
    expect(btn.getAttribute("aria-expanded")).toBe("true");
    pointer("pointerover", btn);
    pointer("pointerout", btn);
    expect(document.activeElement).toBe(btn);
    expect(btn.getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(btn, { key: "Escape" });
    expect(btn.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(btn);
  });

  it("an unfocused hover opens on enter and closes on leave", () => {
    const { getByRole } = render(<Gloss text={SENTENCE} placement="chip" />);
    const btn = getByRole("button", { name: SENTENCE });
    expect(btn.getAttribute("aria-expanded")).toBe("false");
    pointer("pointerover", btn);
    expect(btn.getAttribute("aria-expanded")).toBe("true");
    pointer("pointerout", btn);
    expect(btn.getAttribute("aria-expanded")).toBe("false");
  });
});
