/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Dock } from "../../src/mail/index.js";

afterEach(cleanup);

describe("Dock's more entry, its open state", () => {
  it("says its open state as a menu, and none before the drawer, which is a dialog and says itself", () => {
    const onPress = vi.fn();
    const base = { label: "Places", floor: 0, places: [] };
    const { rerender } = render(
      <Dock {...base} more={{ label: "More", drawer: true, expanded: false, onPress }} />,
    );
    const entry = () => screen.getByRole("button", { name: "More" });
    expect(entry().getAttribute("aria-haspopup")).toBe("dialog");
    expect(entry().hasAttribute("aria-expanded")).toBe(false);
    fireEvent.click(entry());
    rerender(<Dock {...base} more={{ label: "More", drawer: true, expanded: true, onPress }} />);
    expect(entry().hasAttribute("aria-expanded")).toBe(false);
    expect(onPress).toHaveBeenCalledTimes(1);
    rerender(<Dock {...base} more={{ label: "More", drawer: true, expanded: false, onPress }} />);
    expect(entry().hasAttribute("aria-expanded")).toBe(false);
    rerender(<Dock {...base} more={{ label: "More", drawer: false, expanded: true, onPress }} />);
    expect(entry().getAttribute("aria-haspopup")).toBe("menu");
    expect(entry().getAttribute("aria-expanded")).toBe("true");
    rerender(<Dock {...base} more={{ label: "More", onPress }} />);
    expect(entry().hasAttribute("aria-expanded")).toBe(false);
  });
});
