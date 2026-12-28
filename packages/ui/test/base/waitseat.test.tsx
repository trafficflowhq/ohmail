/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WaitRow } from "../../src/base/index.js";

afterEach(cleanup);

describe("a waiting row keeps the place when its answers change", () => {
  it("an answer that goes away leaves focus on the row, which can rest the place", () => {
    const open = vi.fn();
    const again = vi.fn();
    const { rerender } = render(
      <WaitRow
        what="Planning"
        why="Waiting"
        acts={[
          { label: "Open event", onPress: open },
          { label: "Retry", onPress: again },
        ]}
      />,
    );
    const retry = screen.getByRole("button", { name: "Retry" });
    retry.focus();
    expect(document.activeElement).toBe(retry);
    rerender(<WaitRow what="Planning" why="Waiting" acts={[{ label: "Open event", onPress: open }]} />);
    const row = screen.getByRole("listitem");
    expect(document.activeElement).toBe(row);
    expect(row.getAttribute("tabindex")).toBe("-1");
    expect(open).not.toHaveBeenCalled();
    expect(again).not.toHaveBeenCalled();
  });

  it("a renamed answer leaves focus on the row", () => {
    const open = vi.fn();
    const { rerender } = render(
      <WaitRow what="Planning" why="Waiting" acts={[{ label: "Review", onPress: open }]} />,
    );
    screen.getByRole("button", { name: "Review" }).focus();
    rerender(<WaitRow what="Planning" why="Waiting" acts={[{ label: "Open event", onPress: open }]} />);
    expect(document.activeElement).toBe(screen.getByRole("listitem"));
  });

  it("focus on a button outside the row stays on it", () => {
    const again = vi.fn();
    const { rerender } = render(
      <>
        <button type="button">Elsewhere</button>
        <WaitRow what="Planning" why="Waiting" acts={[{ label: "Retry", onPress: again }]} />
      </>,
    );
    const outside = screen.getByRole("button", { name: "Elsewhere" });
    outside.focus();
    rerender(
      <>
        <button type="button">Elsewhere</button>
        <WaitRow what="Planning" why="Waiting" acts={[]} />
      </>,
    );
    expect(document.activeElement).toBe(outside);
    expect(again).not.toHaveBeenCalled();
  });
});
