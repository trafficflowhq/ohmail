/** @vitest-environment jsdom */
/*
 * Quick add stays open when a child of it has already handled the Escape: a key a child answered for
 * (defaultPrevented) closes nothing and adds nothing. An ordinary Escape still closes once and does
 * not reach a wrapper around it; plain Enter on the line adds.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QuickAdd } from "@ohmail/ui/calendar";

afterEach(cleanup);

describe("quick add and the keys of its children", () => {
  it("an Escape a child has answered for closes nothing and adds nothing", () => {
    const close = vi.fn();
    const onAdd = vi.fn();
    render(
      <QuickAdd
        label="New"
        tone="neutral"
        line={{ value: "", label: "Line", placeholder: "Event" }}
        close={{ label: "Close", onPress: close }}
        onAdd={onAdd}
      >
        <input aria-label="Field" onKeyDown={(e) => e.preventDefault()} />
      </QuickAdd>,
    );
    const line = screen.getByRole("textbox", { name: "Field" });
    fireEvent.keyDown(line, { key: "Escape" });
    expect(close).not.toHaveBeenCalled();
    expect(onAdd).not.toHaveBeenCalled();
    fireEvent.keyDown(line, { key: "Enter" });
    expect(onAdd).not.toHaveBeenCalled();
  });

  it("an ordinary Escape closes once and stops at quick add; plain Enter adds", () => {
    const close = vi.fn();
    const onAdd = vi.fn();
    const wrapper = vi.fn();
    render(
      <div onKeyDown={wrapper}>
        <QuickAdd
          label="New"
          tone="neutral"
          line={{ value: "", label: "Line", placeholder: "Event" }}
          close={{ label: "Close", onPress: close }}
          onAdd={onAdd}
        >
          <input aria-label="Field" />
        </QuickAdd>
      </div>,
    );
    const line = screen.getByRole("textbox", { name: "Field" });
    fireEvent.keyDown(line, { key: "Escape" });
    expect(close).toHaveBeenCalledTimes(1);
    expect(wrapper).not.toHaveBeenCalled();
    fireEvent.keyDown(line, { key: "Enter" });
    expect(onAdd).toHaveBeenCalledTimes(1);
  });
});
