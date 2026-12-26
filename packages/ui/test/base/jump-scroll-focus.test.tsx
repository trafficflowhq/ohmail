/** @vitest-environment jsdom */
/**
 * A SCROLL THAT HIDES THE WAY BACK BEFORE ANY PRESS STILL LEAVES THE KEYS SOMEWHERE: when the latest letter
 * arrives and the column hides its jump button, the keys that stood on the hidden button go to the box a press
 * would scroll; keys on anything else stay where they are.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { JumpBack } from "../../src/base/index.js";

const fixtures: HTMLElement[] = [];

afterEach(() => {
  cleanup();
  for (const node of fixtures) node.remove();
  fixtures.length = 0;
});

function scrollBox(): HTMLElement {
  const target = document.createElement("div");
  target.tabIndex = -1;
  document.body.append(target);
  fixtures.push(target);
  return target;
}

describe("when hiding takes the button under the keys", () => {
  it("hands them to the scroll box without a press", () => {
    const target = scrollBox();
    const onPress = vi.fn();
    const { rerender } = render(
      <JumpBack label="Latest" to="end" shown focusTarget={target} onPress={onPress} />,
    );
    screen.getByRole("button", { name: "Latest" }).focus();
    rerender(<JumpBack label="Latest" to="end" shown={false} focusTarget={target} onPress={onPress} />);
    expect(document.activeElement).toBe(target);
    expect(onPress).not.toHaveBeenCalled();
  });

  it("leaves the keys on a control beside it", () => {
    const target = scrollBox();
    const { rerender } = render(
      <>
        <JumpBack label="Latest" to="end" shown focusTarget={target} />
        <button type="button">The letter before</button>
      </>,
    );
    const neighbour = screen.getByRole("button", { name: "The letter before" });
    neighbour.focus();
    rerender(
      <>
        <JumpBack label="Latest" to="end" shown={false} focusTarget={target} />
        <button type="button">The letter before</button>
      </>,
    );
    expect(document.activeElement).toBe(neighbour);
  });
});
