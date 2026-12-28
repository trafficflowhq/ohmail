/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { useRef, type CSSProperties } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useOverlayFocus } from "../../src/base/Overlays/overlay-focus.js";

afterEach(cleanup);

let trigger: HTMLButtonElement;

/** The plan's adaptation: a panel the hook leaves alone where a finger is used. */
function Panel({ open, touch }: { open: boolean; touch: string }) {
  const box = useRef<HTMLDivElement>(null);
  useOverlayFocus(
    open,
    box,
    (el) => el.querySelector("button"),
    () => trigger,
    true,
  );
  if (!open) return null;
  return (
    <div ref={box} style={{ "--oh-touch": touch } as CSSProperties}>
      <button type="button">inside</button>
    </div>
  );
}

describe("a touch menu keeps the caret in the field that opened it", () => {
  it("on touch the input stays focused and is not blurred when the menu closes", () => {
    trigger = document.createElement("button");
    const input = document.createElement("input");
    document.body.append(input, trigger);
    input.focus();
    const view = render(<Panel open touch="1" />);
    const blurred = vi.fn();
    input.addEventListener("blur", blurred);
    expect(document.activeElement).toBe(input);
    view.rerender(<Panel open={false} touch="1" />);
    expect(document.activeElement).toBe(input);
    expect(blurred).toHaveBeenCalledTimes(0);
    input.remove();
    trigger.remove();
  });

  it("with keys the first stop takes them on open and the trigger gets them back on close", () => {
    trigger = document.createElement("button");
    const input = document.createElement("input");
    document.body.append(input, trigger);
    input.focus();
    const view = render(<Panel open touch="0" />);
    expect(document.activeElement?.textContent).toBe("inside");
    view.rerender(<Panel open={false} touch="0" />);
    expect(document.activeElement).toBe(trigger);
    input.remove();
    trigger.remove();
  });
});
