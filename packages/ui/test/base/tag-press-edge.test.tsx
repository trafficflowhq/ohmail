/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Field } from "../../src/base/index.js";

afterEach(cleanup);

describe("Field", () => {
  it("Enter that stays down says the first press only, and the key is not cancelled", () => {
    const onEnter = vi.fn();
    render(<Field label="Tag" value="Work" onChange={() => {}} onEnter={onEnter} />);
    const box = screen.getByLabelText("Tag");
    const first = fireEvent.keyDown(box, { key: "Enter" });
    const held = fireEvent.keyDown(box, { key: "Enter", repeat: true });
    expect([first, held]).toEqual([true, true]);
    expect(onEnter).toHaveBeenCalledTimes(1);
  });

  it("a composition's Enter spends nothing: after it a held press is still held and a fresh press still counts", () => {
    const onEnter = vi.fn();
    render(<Field label="Tag" value="Work" onChange={() => {}} onEnter={onEnter} />);
    const box = screen.getByLabelText("Tag");
    fireEvent.keyDown(box, { key: "Enter" });
    expect(onEnter).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(box, { key: "Enter", repeat: true });
    expect(onEnter).toHaveBeenCalledTimes(1);
    /* The Enter that ends an input method's composition says only its key code. */
    fireEvent.keyDown(box, { key: "Enter", keyCode: 229 });
    expect(onEnter).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(box, { key: "Enter", keyCode: 13 });
    expect(onEnter).toHaveBeenCalledTimes(2);
  });
});
