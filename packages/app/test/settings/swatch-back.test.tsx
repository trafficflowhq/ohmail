/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PaletteSwatches } from "../../src/settings/general/PaletteSwatches.js";

const group = () => screen.getByRole("radiogroup", { name: "Palette" });
const radios = () => screen.getAllByRole("radio");

/** Standard focused, as tabbing into the row leaves it. */
function mount() {
  const onChange = vi.fn<(next: string | null) => void>();
  render(
    <PaletteSwatches label="Palette" standard="Standard" scheme="light" value={null} onChange={onChange} />,
  );
  radios()[0]!.focus();
  return onChange;
}

afterEach(cleanup);

describe("alt arrows leave the palette row alone", () => {
  it("alt left and alt right are the browser's, not the row's", () => {
    const onChange = mount();
    expect(fireEvent.keyDown(group(), { key: "ArrowLeft", altKey: true, cancelable: true })).toBe(true);
    expect(fireEvent.keyDown(group(), { key: "ArrowRight", altKey: true, cancelable: true })).toBe(true);
    expect(onChange).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(radios()[0]);
  });

  it("plain right moves and chooses the next palette", () => {
    const onChange = mount();
    expect(fireEvent.keyDown(group(), { key: "ArrowRight", cancelable: true })).toBe(false);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith("catppuccin");
    expect(document.activeElement).toBe(radios()[1]);
  });

  it("plain left from the first swatch wraps to the last", () => {
    const onChange = mount();
    expect(fireEvent.keyDown(group(), { key: "ArrowLeft", cancelable: true })).toBe(false);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith("white");
    expect(document.activeElement).toBe(radios()[radios().length - 1]);
  });
});
