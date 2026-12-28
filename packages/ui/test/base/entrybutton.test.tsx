/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Overlay } from "../../src/base/Overlays/Overlay.js";
import { RadioLines } from "../../src/base/Primitives/RadioLines.js";

afterEach(cleanup);

describe("a dialog opens on the first button in its tab order", () => {
  it("focuses the checked radio when the first carries tabIndex -1", () => {
    render(
      <Overlay open className="box" label="Choose" onClose={() => {}}>
        <RadioLines
          label="Place"
          value="b"
          options={[
            { value: "a", label: "A" },
            { value: "b", label: "B" },
          ]}
        />
      </Overlay>,
    );
    expect(document.activeElement?.textContent).toBe("B");
  });

  it("passes over a button that sits inside a hidden section", () => {
    render(
      <Overlay open className="box" label="Choose" onClose={() => {}}>
        <div style={{ display: "none" }}>
          <button type="button">Hidden</button>
        </div>
        <button type="button">Visible</button>
      </Overlay>,
    );
    expect(document.activeElement?.textContent).toBe("Visible");
  });

  it("still honours an explicit first over the tab order", () => {
    render(
      <Overlay
        open
        className="box"
        label="Choose"
        onClose={() => {}}
        first={(box) => box.querySelectorAll("button")[1]}
      >
        <button type="button">Plain one</button>
        <button type="button">Plain two</button>
      </Overlay>,
    );
    expect(document.activeElement?.textContent).toBe("Plain two");
  });
});
