/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";

afterEach(cleanup);
import { mailContextTrigger } from "../../src/base/Overlays/menu-place.js";

function renderMailButton(open: ReturnType<typeof vi.fn>) {
  const view = render(
    createElement("button", {
      type: "button",
      ...mailContextTrigger(open),
    }),
  );
  return { button: view.getByRole("button"), open };
}

describe("the dedicated menu key with another key held", () => {
  it.each([
    ["ctrlKey", { ctrlKey: true }],
    ["altKey", { altKey: true }],
    ["metaKey", { metaKey: true }],
  ] as const)("the raw menu key held with %s stays with the system", (_label, modifiers) => {
    const { button, open } = renderMailButton(vi.fn());
    fireEvent.keyDown(button, { key: "ContextMenu", ...modifiers });
    expect(open).not.toHaveBeenCalled();
  });

  it("a plain menu key press opens the menu once at the button", () => {
    const { button, open } = renderMailButton(vi.fn());
    fireEvent.keyDown(button, { key: "ContextMenu" });
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith(button, button);
  });
});
