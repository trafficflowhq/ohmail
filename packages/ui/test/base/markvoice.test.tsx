/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Empty } from "../../src/base/Feedback/Empty.js";
import { Mark } from "../../src/base/Primitives/Mark.js";

afterEach(cleanup);

describe("Mark, named for what reads it", () => {
  it("is an image named by its letters, with no bell in it", () => {
    render(<Empty mark="oh" label="No mail" />);
    expect(screen.getByRole("img", { name: "oh." })).toBeTruthy();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("is a group when it holds a bell, with the letters hidden so the name is said once", () => {
    const onRing = vi.fn();
    const { rerender } = render(<Mark>oh</Mark>);
    rerender(<Mark bell={{ label: "Ring", onRing }}>oh</Mark>);
    const group = screen.getByRole("group", { name: "oh." });
    expect(group.querySelector("[aria-hidden='true']")?.textContent).toBe("oh");
    fireEvent.click(within(group).getByRole("button", { name: "Ring" }));
    expect(onRing).toHaveBeenCalledTimes(1);
  });
});
