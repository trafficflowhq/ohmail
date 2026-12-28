/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ColumnHandle } from "@ohmail/ui/mail";

afterEach(() => {
  cleanup();
  document.documentElement.style.removeProperty("--ui-zoom");
});

describe("ColumnHandle announces the width the arrow keys resize", () => {
  const handle = () => screen.getByRole("separator", { name: "Width" });
  const drawnAt = (width: number) => {
    const el = document.createElement("div");
    el.getBoundingClientRect = () => new DOMRect(0, 0, width, 100);
    return { current: el };
  };

  it("announces the drawn width in CSS px, not the saved value", () => {
    document.documentElement.style.setProperty("--ui-zoom", "1.25");
    const onChange = vi.fn();
    render(
      <ColumnHandle
        column="list"
        label="Width"
        value={720}
        min={320}
        max={720}
        resizeTarget={drawnAt(500)}
        onChange={onChange}
      />,
    );
    expect(handle().getAttribute("aria-valuenow")).toBe("400");
    expect(onChange).toHaveBeenCalledTimes(0);
    handle().focus();
    expect(fireEvent.keyDown(handle(), { key: "ArrowRight", cancelable: true })).toBe(false);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][0]).toBe(416);
  });

  it("follows the drawn width, and the value again when no target remains", () => {
    document.documentElement.style.setProperty("--ui-zoom", "1.25");
    const onChange = vi.fn();
    const tree = (target?: { current: HTMLElement }) => (
      <ColumnHandle
        column="list"
        label="Width"
        value={400}
        min={320}
        max={720}
        resizeTarget={target}
        onChange={onChange}
      />
    );
    const view = render(tree(drawnAt(550)));
    expect(handle().getAttribute("aria-valuenow")).toBe("440");
    view.rerender(tree());
    expect(handle().getAttribute("aria-valuenow")).toBe("400");
  });
});
