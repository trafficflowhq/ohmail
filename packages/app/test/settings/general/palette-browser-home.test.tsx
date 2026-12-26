/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PaletteSwatches } from "../../../src/settings/general/PaletteSwatches.js";
import { MONO_PALETTES } from "@ohmail/tokens/mono-palettes";

const group = () => screen.getByRole("radiogroup", { name: "Palette" });
const radios = () => screen.getAllByRole("radio");

/** Second swatch focused, the choice standing on the second palette. */
function mount() {
  const onChange = vi.fn<(next: string | null) => void>();
  render(
    <PaletteSwatches
      label="Palette"
      standard="Standard"
      scheme="light"
      value={MONO_PALETTES[1]!.slug}
      onChange={onChange}
    />,
  );
  radios()[1]!.focus();
  return onChange;
}

afterEach(cleanup);

describe("alt home is the browser's, not the palette row's", () => {
  it("cancelable alt home returns true, keeps focus and never chooses", () => {
    const onChange = mount();
    expect(fireEvent.keyDown(group(), { key: "Home", altKey: true, cancelable: true })).toBe(true);
    expect(onChange).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(radios()[1]);
  });

  it("plain home still moves and chooses the first swatch", () => {
    const onChange = mount();
    expect(fireEvent.keyDown(group(), { key: "Home", cancelable: true })).toBe(false);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(null);
    expect(document.activeElement).toBe(radios()[0]);
  });
});
