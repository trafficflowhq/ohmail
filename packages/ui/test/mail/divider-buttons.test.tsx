/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ColumnHandle } from "../../src/mail/index.js";

afterEach(cleanup);

const handle = () => screen.getByRole("separator", { name: "Width" });

/* The test page has no pointer events of its own: a plain mouse event carries the button and the place. */
const drag = (type: string, button: number, clientX: number) =>
  fireEvent(handle(), new MouseEvent(type, { bubbles: true, cancelable: true, button, clientX }));

const setup = () => {
  const onChange = vi.fn();
  render(<ColumnHandle column="list" label="Width" value={320} min={200} max={500} onChange={onChange} />);
  return onChange;
};

describe("divider buttons", () => {
  it.each([2, 1])("a press with button %i leaves the column alone", (button) => {
    const onChange = setup();
    expect(drag("pointerdown", button, 300)).toBe(true);
    expect(handle().hasAttribute("data-dragging")).toBe(false);
    drag("pointermove", button, 340);
    drag("pointerup", button, 340);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("a primary press drags, reports the new width once, and lets go", () => {
    const onChange = setup();
    expect(drag("pointerdown", 0, 300)).toBe(false);
    expect(handle().hasAttribute("data-dragging")).toBe(true);
    drag("pointermove", 0, 340);
    expect(onChange.mock.calls.map((c) => c[0])).toEqual([360]);
    drag("pointerup", 0, 340);
    expect(handle().hasAttribute("data-dragging")).toBe(false);
  });
});
