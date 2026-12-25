/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WaitRow } from "../../src/base/index.js";

afterEach(cleanup);

describe("a waiting row says which item its answers belong to", () => {
  it("two rows for the same wait keep their Retry buttons apart by what, about and why", () => {
    const againA = vi.fn();
    const againB = vi.fn();
    render(
      <div role="list">
        <WaitRow what="Load" about="A" why="Offline" acts={[{ label: "Retry", onPress: againA }]} />
        <WaitRow what="Load" about="B" why="Offline" acts={[{ label: "Retry", onPress: againB }]} />
      </div>,
    );
    const retryA = screen.getByRole("button", { name: "Retry", description: "Load A Offline" });
    const retryB = screen.getByRole("button", { name: "Retry", description: "Load B Offline" });
    expect(retryA.getAttribute("aria-describedby")).not.toBe(retryB.getAttribute("aria-describedby"));
    fireEvent.click(retryB);
    expect(againB).toHaveBeenCalledTimes(1);
    expect(againA).not.toHaveBeenCalled();
  });

  it("a row that drops its about is described by what and why, and both its answers share that", () => {
    const again = vi.fn();
    const discard = vi.fn();
    const { rerender } = render(
      <WaitRow
        what="Load"
        about="A"
        why="Offline"
        acts={[
          { label: "Retry", onPress: again },
          { label: "Discard", onPress: discard },
        ]}
      />,
    );
    rerender(
      <WaitRow
        what="Load"
        why="Slow"
        acts={[
          { label: "Retry", busy: true, onPress: again },
          { label: "Discard", onPress: discard },
        ]}
      />,
    );
    const retry = screen.getByRole("button", { name: "Retry", description: "Load Slow" });
    const ids = (retry.getAttribute("aria-describedby") ?? "").split(" ");
    expect(ids).toHaveLength(2);
    ids.forEach((id) => expect(document.getElementById(id)).toBeTruthy());
    const other = screen.getByRole("button", { name: "Discard", description: "Load Slow" });
    expect(other.getAttribute("aria-describedby")).toBe(retry.getAttribute("aria-describedby"));
    expect(retry.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(retry);
    expect(again).not.toHaveBeenCalled();
    fireEvent.click(other);
    expect(discard).toHaveBeenCalledTimes(1);
  });
});
