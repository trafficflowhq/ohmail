/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MenuItem } from "../../src/base/index.js";

afterEach(cleanup);

describe("MenuItem key shortcut announcement", () => {
  it("keeps the shortcut quiet while the action is disabled", () => {
    const onPress = vi.fn();
    render(
      <MenuItem shortcut="p" keyHint="p" disabled onPress={onPress}>
        Check now
      </MenuItem>,
    );
    const item = screen.getByRole("menuitem", { name: "Check now" });
    expect(item.hasAttribute("aria-keyshortcuts")).toBe(false);
    expect(item.getAttribute("data-shortcut-hint")).toBe("p");
    fireEvent.click(item);
    expect(onPress).not.toHaveBeenCalled();
  });

  it("announces the shortcut once enabled", () => {
    const onPress = vi.fn();
    const { rerender } = render(
      <MenuItem shortcut="p" keyHint="p" disabled onPress={onPress}>
        Check now
      </MenuItem>,
    );
    rerender(
      <MenuItem shortcut="p" keyHint="p" onPress={onPress}>
        Check now
      </MenuItem>,
    );
    const item = screen.getByRole("menuitem", { name: "Check now" });
    expect(item.getAttribute("aria-keyshortcuts")).toBe("p");
    fireEvent.click(item);
    expect(onPress).toHaveBeenCalledTimes(1);
  });
});
