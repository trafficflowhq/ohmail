/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WaitRow } from "../../src/base/index.js";

afterEach(cleanup);

describe("a waiting row says what waits when its answers go away", () => {
  it("the row that takes the place says what, about and why", () => {
    const again = vi.fn();
    const { rerender } = render(
      <WaitRow what="Planning" about="Room" why="Waiting" acts={[{ label: "Retry", onPress: again }]} />,
    );
    screen.getByRole("button", { name: "Retry" }).focus();
    rerender(<WaitRow what="Planning" about="Room" why="Waiting" />);
    expect(document.activeElement).toBe(
      screen.getByRole("listitem", { name: "Planning", description: "Room Waiting" }),
    );
    rerender(<WaitRow what="Planning" why="Waiting" />);
    expect(document.activeElement).toBe(
      screen.getByRole("listitem", { name: "Planning", description: "Waiting" }),
    );
    expect(again).not.toHaveBeenCalled();
  });

  it("before the answers go away, the answer already carries the whole sentence", () => {
    const again = vi.fn();
    render(
      <WaitRow what="Planning" about="Room" why="Waiting" acts={[{ label: "Retry", onPress: again }]} />,
    );
    expect(screen.getByRole("button", { name: "Retry", description: "Planning Room Waiting" })).toBeDefined();
    expect(again).not.toHaveBeenCalled();
  });
});
