/** @vitest-environment jsdom */
/**
 * THE END OF THE LIST IS A DIRECT ACTION: History leads straight somewhere, so its word must not
 * promise a menu that never opens. A plain Slot keeps its menu promise.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Slot } from "../../src/base/index.js";
import { ListTail } from "../../src/mail/index.js";

afterEach(cleanup);

describe("the end of a list", () => {
  it("describes History as a direct action: no popup promised, one call on press", () => {
    const onPress = vi.fn();
    render(<ListTail way={{ label: "History", onPress }}>Older mail</ListTail>);
    const button = screen.getByRole("button", { name: "History" });
    expect(button.hasAttribute("aria-haspopup")).toBe(false);
    expect(button.hasAttribute("aria-expanded")).toBe(false);
    fireEvent.click(button);
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it("keeps a plain Slot announcing the menu it opens", () => {
    render(<Slot>Sort</Slot>);
    const button = screen.getByRole("button", { name: "Sort" });
    expect(button.getAttribute("aria-haspopup")).toBe("menu");
    expect(button.getAttribute("aria-expanded")).toBe("false");
  });
});
