/** @vitest-environment jsdom */
/**
 * THE SQUARES UNDER COMPOSITION AND REPEAT: a key that finishes a candidate leaves everything alone, and Enter with
 * its repeat opens the conversation once, each press still taking the default.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReadSquares } from "../../src/mail/index.js";

afterEach(cleanup);

const square = (name: string) => screen.getByRole("button", { name });
let onJump: ReturnType<typeof vi.fn>;
let onFocusSquare: ReturnType<typeof vi.fn>;

beforeEach(() => {
  onJump = vi.fn();
  onFocusSquare = vi.fn();
  render(
    <ReadSquares
      squares={["unseen", "seen"]}
      here={0}
      axis="column"
      label="Mail"
      names={["One", "Two"]}
      onJump={onJump}
      onFocusSquare={onFocusSquare}
    />,
  );
  square("One").focus();
});

describe("the squares stay quiet under composition and repeat", () => {
  it("Enter, then its repeat, cancel the default and jump just once", () => {
    expect(fireEvent.keyDown(square("One"), { key: "Enter" })).toBe(false);
    expect(fireEvent.keyDown(square("One"), { key: "Enter", repeat: true })).toBe(false);
    expect(onJump.mock.calls.map(([i]) => i)).toEqual([0]);
  });

  it("a composing Space and a candidate arrow leave default, spies and focus alone", () => {
    expect(fireEvent.keyDown(square("One"), { key: " ", isComposing: true })).toBe(true);
    onJump.mockClear();
    onFocusSquare.mockClear();
    expect(fireEvent.keyDown(square("One"), { key: "ArrowDown", keyCode: 229 })).toBe(true);
    expect(onJump).not.toHaveBeenCalled();
    expect(onFocusSquare).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(square("One"));
  });

  it("a repeated ordinary arrow still walks to the next square", () => {
    fireEvent.keyDown(square("One"), { key: "ArrowDown", repeat: true });
    expect(document.activeElement).toBe(square("Two"));
    expect(onFocusSquare.mock.calls.map(([i]) => i)).toEqual([1]);
  });
});
