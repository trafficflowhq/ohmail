/** @vitest-environment jsdom */
/**
 * AFTER THE FOCUSED CLEAR EMPTIES THE FIELD AND DISAPPEARS, THE CARET COMES HOME TO THE SEARCH BOX, unless the
 * caller's own callback already moved it elsewhere.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FindField } from "../../src/base/index.js";

afterEach(cleanup);

describe("after clearing, the caret comes home", () => {
  it("a focused Clear gives the caret back to the emptied field", () => {
    const pressed = vi.fn();
    function Fixture() {
      const [value, setValue] = useState("Mira");
      return (
        <FindField
          label="Search"
          value={value}
          onChange={setValue}
          clear={{
            label: "Clear",
            onPress: () => {
              pressed();
              setValue("");
            },
          }}
        />
      );
    }
    render(<Fixture />);
    const clear = screen.getByRole("button", { name: "Clear" });
    clear.focus();
    fireEvent.click(clear);
    expect(screen.queryByRole("button", { name: "Clear" })).toBeNull();
    expect(pressed).toHaveBeenCalledTimes(1);
    expect(pressed).toHaveBeenCalledWith();
    const box = screen.getByRole("textbox", { name: "Search" });
    expect(box.value).toBe("");
    expect(document.activeElement).toBe(box);
  });

  it("a callback that moved the caret keeps its place", () => {
    function Fixture() {
      const [value, setValue] = useState("Mira");
      const done = useRef<HTMLButtonElement>(null);
      return (
        <div>
          <FindField
            label="Search"
            value={value}
            onChange={setValue}
            clear={{
              label: "Clear",
              onPress: () => {
                setValue("");
                done.current?.focus();
              },
            }}
          />
          <button ref={done} type="button">
            Done
          </button>
        </div>
      );
    }
    render(<Fixture />);
    const clear = screen.getByRole("button", { name: "Clear" });
    clear.focus();
    fireEvent.click(clear);
    expect(screen.queryByRole("button", { name: "Clear" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Done" }));
  });
});
