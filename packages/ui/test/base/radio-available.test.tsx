/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RadioLines } from "@ohmail/ui/base";

afterEach(cleanup);

const four = [
  { value: "a", label: "a" },
  { value: "b", label: "b", disabled: true },
  { value: "c", label: "c" },
  { value: "d", label: "d", disabled: true },
];

function radioNamed(name: string) {
  return screen.getByRole("radio", { name });
}

describe("RadioLines with unavailable choices", () => {
  it("the arrows and the ends step over disabled choices to the next enabled one", () => {
    const onChange = vi.fn();
    render(<RadioLines label="Choice" options={four} value="a" onChange={onChange} />);
    for (const key of ["ArrowDown", "ArrowRight", "ArrowLeft", "ArrowUp", "End"]) {
      onChange.mockClear();
      radioNamed("a").focus();
      fireEvent.keyDown(radioNamed("a"), { key });
      expect(onChange.mock.calls, key).toEqual([["c"]]);
      expect(radioNamed("c")).toBe(document.activeElement);
    }
  });

  it("Alt with an arrow stays the browser's", () => {
    const onChange = vi.fn();
    render(<RadioLines label="Choice" options={four} value="a" onChange={onChange} />);
    for (const key of ["ArrowLeft", "ArrowRight"])
      expect(fireEvent.keyDown(radioNamed("a"), { key, altKey: true }), `${key} is not prevented`).toBe(true);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("Home from a controlled choice focuses and chooses the first enabled one", () => {
    const onChange = vi.fn();
    render(<RadioLines label="Choice" options={four} value="c" onChange={onChange} />);
    fireEvent.keyDown(radioNamed("c"), { key: "Home" });
    expect(onChange).toHaveBeenCalledWith("a");
    expect(radioNamed("a")).toBe(document.activeElement);
  });

  it("with the first disabled and no choice taken, the first enabled one alone is the tab stop", () => {
    render(
      <RadioLines
        label="Choice"
        options={[
          { value: "a", label: "a", disabled: true },
          { value: "b", label: "b" },
          { value: "c", label: "c" },
        ]}
        value={"missing" as "a" | "b" | "c"}
      />,
    );
    expect(radioNamed("a").tabIndex).toBe(-1);
    expect(radioNamed("b").tabIndex).toBe(0);
    expect(radioNamed("c").tabIndex).toBe(-1);
  });

  it("the chosen one switched off leaves the first enabled choice as the way in", () => {
    render(
      <RadioLines
        label="Choice"
        options={[
          { value: "a", label: "a", disabled: true },
          { value: "b", label: "b" },
        ]}
        value="a"
      />,
    );
    expect(radioNamed("a").getAttribute("aria-checked")).toBe("true");
    expect(radioNamed("a").tabIndex).toBe(-1);
    expect(radioNamed("b").tabIndex).toBe(0);
  });

  it("with every choice disabled there is no tab stop and the arrows do nothing", () => {
    const onChange = vi.fn();
    render(
      <RadioLines
        label="Choice"
        options={[
          { value: "a", label: "a", disabled: true },
          { value: "b", label: "b", disabled: true },
        ]}
        value={"missing" as "a" | "b"}
        onChange={onChange}
      />,
    );
    for (const radio of screen.getAllByRole("radio")) {
      expect(radio.tabIndex).toBe(-1);
    }
    fireEvent.keyDown(screen.getByRole("radio", { name: "a" }), { key: "ArrowDown" });
    expect(onChange).not.toHaveBeenCalled();
  });

  it("a click on an enabled choice still takes it", () => {
    const onChange = vi.fn();
    render(<RadioLines label="Choice" options={four} value="a" onChange={onChange} />);
    fireEvent.click(radioNamed("c"));
    expect(onChange).toHaveBeenCalledWith("c");
  });
});
