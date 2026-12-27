/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Menu, MenuItem } from "../../src/base/index.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Menu at a point", () => {
  it("keeps its place inside the window when the window shrinks", () => {
    let stage = new DOMRect(0, 0, 1280, 800);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => stage);
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(200);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(160);
    const onClose = vi.fn();
    render(
      <Menu open anchor={{ x: 1030, y: 580 }} onClose={onClose} kind="context" label="Link">
        <MenuItem onPress={() => {}}>Copy</MenuItem>
      </Menu>,
    );
    const menu = document.querySelector<HTMLElement>(".oh-menu");
    expect(menu).not.toBeNull();
    expect(menu?.style.left).toBe("1030px");
    expect(menu?.style.top).toBe("582px");
    stage = new DOMRect(0, 0, 800, 500);
    window.dispatchEvent(new Event("resize"));
    expect(menu?.style.left).toBe("592px");
    expect(menu?.style.top).toBe("332px");
    expect(onClose).not.toHaveBeenCalled();
  });
});
