/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Overlay } from "../../src/base/Overlays/Overlay.js";

const calls: string[] = [];

function Page({ labels }: { labels: string[] }) {
  return (
    <main>
      {labels.map((label) => (
        <Overlay key={label} open label={label} className="test" onClose={() => calls.push(label)}>
          <button type="button">{label}</button>
        </Overlay>
      ))}
    </main>
  );
}

describe("a held Escape through a focus change", () => {
  afterEach(() => {
    cleanup();
    calls.length = 0;
  });

  it("keeps the layer below a held key when focus moves into it, then a fresh press closes it", () => {
    const { rerender } = render(<Page labels={["outer"]} />);
    rerender(<Page labels={["outer", "inner"]} />);

    // A fresh Escape on the inner button reaches the inner layer first, once.
    const innerButton = screen.getByRole("button", { name: "inner" });
    innerButton.focus();
    expect(fireEvent.keyDown(innerButton, { key: "Escape", cancelable: true })).toBe(false);
    expect(calls).toEqual(["inner"]);

    // Focus moves to the outer button and the key is still held: the repeat must not close outer.
    rerender(<Page labels={["outer"]} />);
    const outerButton = screen.getByRole("button", { name: "outer" });
    outerButton.focus();
    expect(fireEvent.keyDown(outerButton, { key: "Escape", cancelable: true, repeat: true })).toBe(false);
    expect(calls).toEqual(["inner"]);
    expect(document.activeElement).toBe(outerButton);

    // A fresh Escape on that same button now closes the layer that remains.
    fireEvent.keyDown(outerButton, { key: "Escape", cancelable: true });
    expect(calls).toEqual(["inner", "outer"]);
  });
});
