/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RuleLine } from "../../src/mail/index.js";

afterEach(cleanup);

describe("RuleLine sender contact button", () => {
  it("advertises the dialog it opens, and passes itself to onContact once", () => {
    const onContact = vi.fn();
    render(
      <RuleLine
        who="a@example.invalid"
        person={{ name: "Ada", address: "a@example.invalid", label: "Ada", onContact }}
        goes={"goes to News"}
      />,
    );
    const circle = screen.getByRole("button", { name: "Ada" });
    expect(circle.getAttribute("aria-haspopup")).toBe("dialog");
    fireEvent.click(circle);
    expect(onContact).toHaveBeenCalledTimes(1);
    expect(onContact).toHaveBeenCalledWith(circle);
  });

  it("for a whole domain shows no contact button", () => {
    const { rerender } = render(<RuleLine who="a@example.invalid" goes={"goes to News"} />);
    rerender(<RuleLine who="example.invalid" goes={"goes to News"} />);
    expect(screen.queryByRole("button", { name: "example.invalid" })).toBeNull();
    expect(screen.queryByRole("button", { name: /@/ })).toBeNull();
  });
});
