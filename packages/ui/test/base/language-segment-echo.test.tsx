/** @vitest-environment jsdom */
/** A language segment's printed name already says the language, so its description must not repeat it. */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Seg, type SegOption } from "../../src/base/Primitives/Seg.js";

afterEach(cleanup);

const options: readonly SegOption<string>[] = [
  { value: "en", label: "EN", ariaLabel: "EN · English", title: "English" },
  { value: "de", label: "DE", ariaLabel: "DE · Deutsch", title: "Deutsch" },
];

describe("language segments say the language once", () => {
  it("the name already carries the title, so no description repeats it", () => {
    render(<Seg label="Language" value="en" fit="tight" options={options} />);
    const english = screen.getByRole("button", { name: "EN · English" });
    const german = screen.getByRole("button", { name: "DE · Deutsch" });
    expect(english.getAttribute("aria-description")).toBeNull();
    expect(german.getAttribute("aria-description")).toBeNull();
    expect(english.getAttribute("data-tip")).toBe("English");
    expect(german.getAttribute("data-tip")).toBe("Deutsch");
  });

  it("a different title is still told as the description", () => {
    const other: readonly SegOption<string>[] = [
      { value: "en", label: "EN", ariaLabel: "EN · English", title: "Available offline" },
      { value: "de", label: "DE", ariaLabel: "DE · Deutsch", title: "Available offline" },
    ];
    render(<Seg label="Language" value="en" fit="tight" options={other} />);
    const german = screen.getByRole("button", { name: "DE · Deutsch" });
    expect(german.getAttribute("aria-description")).toBe("Available offline");
    expect(german.getAttribute("data-tip")).toBe("Available offline");
  });
});
