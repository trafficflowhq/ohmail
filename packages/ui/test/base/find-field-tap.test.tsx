/** @vitest-environment jsdom */
/**
 * A tap on the sign or on the elapsed time reaches the search box too: every noninteractive part of the
 * field sends the caret to the input, while the controls inside it keep their own behaviour.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FindField } from "../../src/base/index.js";

afterEach(cleanup);

describe("a tap away from the words still reaches the box", () => {
  it("clicking the sign or the elapsed time focuses the textbox", () => {
    const changed = vi.fn();
    render(<FindField label="Search" value="tea" took="12 ms" onChange={changed} />);
    const box = screen.getByRole("textbox", { name: "Search" });
    const field = document.querySelector(".oh-findfield") as HTMLElement;
    const sign = field.querySelector("svg") as SVGElement;
    expect(sign).not.toBeNull();
    fireEvent.click(sign.firstElementChild as Element);
    expect(document.activeElement).toBe(box);
    box.blur();
    expect(document.activeElement).not.toBe(box);
    fireEvent.click(screen.getByText("12 ms"));
    expect(document.activeElement).toBe(box);
    expect(box.value).toBe("tea");
    expect(changed).not.toHaveBeenCalled();
  });

  it("the chip keeps its own press and holds the focus", () => {
    const removed = vi.fn();
    render(
      <FindField
        label="Search"
        value="tea"
        onChange={vi.fn()}
        chip={{ label: "West", remove: "Remove West", onRemove: removed }}
      />,
    );
    const chip = screen.getByRole("button", { name: "Remove West" });
    chip.focus();
    fireEvent.click(screen.getByText("West"));
    expect(removed).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(chip);
  });
});
