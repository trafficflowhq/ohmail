/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RadioLines } from "@ohmail/ui/base";

afterEach(cleanup);

function radioNamed(name: string) {
  return screen.getByRole("radio", { name });
}

describe("RadioLines with fast arrow presses", () => {
  it("two ArrowRight presses from successive focused choices ask for the next two, value held", () => {
    const onChange = vi.fn();
    render(
      <RadioLines
        label="Choice"
        options={[
          { value: "a", label: "a" },
          { value: "b", label: "b" },
          { value: "c", label: "c" },
        ]}
        value="a"
        onChange={onChange}
      />,
    );
    radioNamed("a").focus();
    fireEvent.keyDown(radioNamed("a"), { key: "ArrowRight" });
    expect(document.activeElement).toBe(radioNamed("b"));
    fireEvent.keyDown(radioNamed("b"), { key: "ArrowRight" });
    expect(onChange.mock.calls).toEqual([["b"], ["c"]]);
    expect(radioNamed("c")).toBe(document.activeElement);
    // The value stays put, so the first choice is still checked and the tab stop.
    expect(radioNamed("a").getAttribute("aria-checked")).toBe("true");
    expect(radioNamed("a").tabIndex).toBe(0);
    expect(radioNamed("b").tabIndex).toBe(-1);
    expect(radioNamed("c").tabIndex).toBe(-1);
  });

  it("steps skip a disabled choice between them and the ends still pick first and last", () => {
    const onChange = vi.fn();
    render(
      <RadioLines
        label="Choice"
        options={[
          { value: "a", label: "a" },
          { value: "b", label: "b" },
          { value: "d", label: "d", disabled: true },
          { value: "c", label: "c" },
        ]}
        value="a"
        onChange={onChange}
      />,
    );
    radioNamed("c").focus();
    fireEvent.keyDown(radioNamed("c"), { key: "ArrowLeft" });
    expect(onChange.mock.calls).toEqual([["b"]]);
    expect(radioNamed("b")).toBe(document.activeElement);
    fireEvent.keyDown(radioNamed("b"), { key: "ArrowRight" });
    fireEvent.keyDown(radioNamed("c"), { key: "ArrowRight" });
    expect(onChange.mock.calls).toEqual([["b"], ["c"], ["a"]]);
    expect(radioNamed("a")).toBe(document.activeElement);
    onChange.mockClear();
    fireEvent.keyDown(radioNamed("a"), { key: "Home" });
    expect(onChange).toHaveBeenCalledWith("a");
    expect(radioNamed("a")).toBe(document.activeElement);
    fireEvent.keyDown(radioNamed("a"), { key: "End" });
    expect(onChange).toHaveBeenCalledWith("c");
    expect(radioNamed("c")).toBe(document.activeElement);
  });
});
