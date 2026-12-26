/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { Palette } from "../../src/base/index.js";

afterEach(cleanup);

function renderPalette() {
  render(
    <Palette
      open
      label="Commands"
      inputLabel="Find"
      placeholder="Type"
      query=""
      onQuery={vi.fn()}
      commands={[
        { id: "ohbox", label: "Go to the Ohbox", icon: "ohbox", keys: ["g", "o"] },
        { id: "news", label: "News", icon: "news" },
      ]}
      onRun={vi.fn()}
      empty="Empty"
      onKey={() => false}
    />,
  );
}

describe("the palette says the keys beside a command", () => {
  it("gives the option with keys an accessible description of them", () => {
    renderPalette();

    const option = screen.getByRole("option", { name: "Go to the Ohbox", description: "g o" });
    expect(option.textContent).toBe("Go to the Ohboxgo");
  });

  it("leaves the option without keys without a description", () => {
    renderPalette();

    const option = screen.getByRole("option", { name: "News" });
    expect(option.textContent).toBe("News");
    expect(option.getAttribute("aria-describedby")).toBeNull();
    expect(document.getElementById(`${option.id}-keys`)).toBeNull();
  });
});
