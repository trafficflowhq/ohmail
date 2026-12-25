/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PaletteSwatches } from "../../src/settings/general/PaletteSwatches.js";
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

describe("page keys leave the palette row alone", () => {
  it("ctrl home and meta arrow down are the browser's, not the row's", () => {
    const onChange = mount();
    expect(fireEvent.keyDown(group(), { key: "Home", ctrlKey: true, cancelable: true })).toBe(true);
    expect(fireEvent.keyDown(group(), { key: "ArrowDown", metaKey: true, cancelable: true })).toBe(true);
    expect(onChange).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(radios()[1]);
  });

  it("plain home moves and chooses Standard", () => {
    const onChange = mount();
    expect(fireEvent.keyDown(group(), { key: "Home", cancelable: true })).toBe(false);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(null);
    expect(document.activeElement).toBe(radios()[0]);
  });
});
