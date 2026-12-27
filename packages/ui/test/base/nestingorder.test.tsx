/** @vitest-environment jsdom */
import { cleanup, render, fireEvent } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Overlay } from "../../src/base/Overlays/Overlay.js";
import { closeTopOverlay } from "../../src/base/Overlays/overlay-escape.js";

afterEach(cleanup);

describe("nesting order", () => {
  it("Back and Escape close the inner layer of two opened together", () => {
    const calls: string[] = [];
    const view = render(
      <>
        <Overlay open className="test" label="outer" onClose={() => calls.push("outer")}>
          <div>
            <button type="button">inner trigger</button>
            <Overlay open className="test" label="inner" onClose={() => calls.push("inner")}>
              <button type="button">inner button</button>
            </Overlay>
          </div>
        </Overlay>
      </>,
    );
    expect(closeTopOverlay()).toBe(true);
    expect(calls).toEqual(["inner"]);
    fireEvent.keyDown(view.getByRole("button", { name: "inner button" }), { key: "Escape" });
    expect(calls).toEqual(["inner", "inner"]);
  });

  it("Back falls to the outer layer once the inner one is gone", () => {
    const calls: string[] = [];
    const view = render(
      <Overlay open className="test" label="outer" onClose={() => calls.push("outer")}>
        <button type="button">outer button</button>
      </Overlay>,
    );
    expect(closeTopOverlay()).toBe(true);
    expect(calls).toEqual(["outer"]);
    view.unmount();
    expect(closeTopOverlay()).toBe(false);
  });
});
