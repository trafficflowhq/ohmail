/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ColumnHandle } from "@ohmail/ui/mail";

afterEach(() => {
  cleanup();
  document.documentElement.style.removeProperty("--ui-zoom");
});

describe("ColumnHandle arrow steps under a stamped text size", () => {
  const handle = () => screen.getByRole("separator", { name: "Width" });
  const drawnAt = (width: number) => {
    const el = document.createElement("div");
    el.getBoundingClientRect = () => new DOMRect(0, 0, width, 100);
    return { current: el };
  };

  it("steps Left from the drawn width in CSS px, not the saved value", () => {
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
    handle().focus();
    expect(fireEvent.keyDown(handle(), { key: "ArrowLeft", cancelable: true })).toBe(false);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][0]).toBe(384);
  });

  it("steps Right from the measured track when it differs from the value", () => {
    document.documentElement.style.setProperty("--ui-zoom", "1.25");
    const onChange = vi.fn();
    render(
      <ColumnHandle
        column="list"
        label="Width"
        value={400}
        min={320}
        max={720}
        resizeTarget={drawnAt(550)}
        onChange={onChange}
      />,
    );
    handle().focus();
    expect(fireEvent.keyDown(handle(), { key: "ArrowRight", cancelable: true })).toBe(false);
    expect(onChange.mock.calls[0][0]).toBe(456);
  });

  it("steps from the value when there is no resizeTarget", () => {
    document.documentElement.style.setProperty("--ui-zoom", "1.25");
    const onChange = vi.fn();
    render(<ColumnHandle column="list" label="Width" value={400} min={320} max={720} onChange={onChange} />);
    handle().focus();
    expect(fireEvent.keyDown(handle(), { key: "ArrowRight", cancelable: true })).toBe(false);
    expect(onChange.mock.calls[0][0]).toBe(416);
  });
});
