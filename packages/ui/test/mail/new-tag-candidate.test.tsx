/** @vitest-environment jsdom */
/**
 * The new tag's field and the input method's Escape.
 *
 * A candidate a person dismisses with Escape arrives with keyCode 229 and no isComposing flag: that key is the
 * word's, so the written name must stay; only an ordinary Escape clears it.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AddPanel } from "../../src/mail/Settings/AddPanel.js";

afterEach(cleanup);

describe("New tag field keys", () => {
  it("an ending composition (keyCode 229, not composing) keeps the written name", () => {
    const onEscape = vi.fn();
    const onPress = vi.fn();
    render(
      <AddPanel
        label="New tag"
        value="旅行"
        onChange={vi.fn()}
        add={{ label: "Add", onPress }}
        onEscape={onEscape}
      />,
    );
    const box = screen.getByRole("textbox", { name: "New tag" });
    fireEvent.keyDown(box, { key: "Escape", keyCode: 229, isComposing: false });
    expect(onEscape).not.toHaveBeenCalled();
    expect(onPress).not.toHaveBeenCalled();
  });

  it("an ordinary Escape clears the name once", () => {
    const onEscape = vi.fn();
    const onPress = vi.fn();
    render(
      <AddPanel
        label="New tag"
        value="旅行"
        onChange={vi.fn()}
        add={{ label: "Add", onPress }}
        onEscape={onEscape}
      />,
    );
    const box = screen.getByRole("textbox", { name: "New tag" });
    fireEvent.keyDown(box, { key: "Escape", keyCode: 27, isComposing: false });
    expect(onEscape).toHaveBeenCalledTimes(1);
    expect(onPress).not.toHaveBeenCalled();
  });
});
