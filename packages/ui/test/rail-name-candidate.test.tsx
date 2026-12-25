/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RailField } from "../src/mail/Shell/RailField.js";

afterEach(cleanup);

describe("RailField keeps a name open while a character is still being composed", () => {
  const typing = () => {
    const onCommit = vi.fn();
    const onCancel = vi.fn();
    render(<RailField label="Tag" value=" 東京 " onCommit={onCommit} onCancel={onCancel} />);
    return { box: screen.getByRole("textbox", { name: "Tag" }), onCommit, onCancel };
  };

  it("leaves the input method's Enter and Escape to the input method", () => {
    const { box, onCommit, onCancel } = typing();
    /* keyCode 229 with isComposing false is what a real input method sends while a word is open. */
    expect(fireEvent.keyDown(box, { key: "Enter", keyCode: 229, isComposing: false })).toBe(true);
    expect(fireEvent.keyDown(box, { key: "Escape", keyCode: 229, isComposing: false })).toBe(true);
    expect(onCommit).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("takes an ordinary Enter as the finished name", () => {
    const { box, onCommit, onCancel } = typing();
    expect(fireEvent.keyDown(box, { key: "Enter" })).toBe(false);
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith("東京");
    expect(onCancel).not.toHaveBeenCalled();
  });
});
