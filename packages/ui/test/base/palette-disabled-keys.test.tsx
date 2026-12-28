/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { PaletteRow } from "../../src/base/Overlays/PaletteRow.js";

afterEach(cleanup);

function row(disabled: boolean) {
  return (
    <PaletteRow
      id="opt"
      marked={false}
      onRun={vi.fn()}
      command={{ id: "mail.move", label: "Move", icon: "move", keys: ["m"], disabled }}
    />
  );
}

describe("the palette announces a key only while its command can run", () => {
  it("says nothing about the keys of a disabled command, though its pill stays", () => {
    render(row(true));

    const option = screen.getByRole("option", { name: "Move" });
    expect(option.getAttribute("aria-describedby")).toBeNull();
    expect(document.getElementById("opt-keys")).toBeNull();
    expect(option.querySelector("kbd")?.textContent).toBe("m");
  });

  it("gives the enabled command the description of its keys", () => {
    const { rerender } = render(row(true));
    rerender(row(false));

    expect(screen.getByRole("option", { name: "Move", description: "m" })).toBeTruthy();
    expect(document.getElementById("opt-keys")?.textContent).toBe("m");
  });
});
