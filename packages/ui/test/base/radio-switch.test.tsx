/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { RadioLines } from "../../src/base/index.js";

afterEach(cleanup);

/** One of two: one stop for the keys, the arrows take the other, and a write on its way takes no more presses. */
it("is one question with one stop, and rests while it is busy", () => {
  const onChange = vi.fn();
  const drawn = (busy: boolean, value: "in" | "all" = "in") => (
    <RadioLines
      kind="switch"
      label="Who gets a reply"
      value={value}
      busy={busy}
      onChange={onChange}
      options={[
        { value: "in", label: "People I've let in" },
        { value: "all", label: "Everyone who writes" },
      ]}
    />
  );
  const { rerender } = render(drawn(false));
  const [first, second] = screen.getAllByRole("radio");
  expect(screen.getByRole("radiogroup", { name: "Who gets a reply" }).getAttribute("aria-busy")).toBeNull();
  expect([first!.tabIndex, second!.tabIndex]).toEqual([0, -1]);
  fireEvent.keyDown(first!, { key: "ArrowRight" });
  expect(onChange.mock.calls).toEqual([["all"]]);

  rerender(drawn(true, "all"));
  expect(screen.getByRole("radiogroup").getAttribute("aria-busy")).toBe("true");
  fireEvent.click(first!);
  fireEvent.keyDown(second!, { key: "ArrowLeft" });
  expect(onChange).toHaveBeenCalledTimes(1);
});
