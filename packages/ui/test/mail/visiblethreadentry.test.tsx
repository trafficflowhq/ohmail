/** @vitest-environment jsdom */
/**
 * Before the reader's place is known (here undefined), the roving tab stop must land on the run's first visible
 * square — not on a square zero that the run hides.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReadSquares } from "../../src/mail/Lists/ReadSquares.js";

afterEach(cleanup);

const ids = ["a", "b", "c", "d", "e"];
const run = { from: 2, to: 5, scale: [0, 0, 0.55, 1, 1] };

const walk = (here: number | undefined, onJump: () => void) => (
  <ReadSquares
    axis="column"
    label="Thread"
    squares={ids.map(() => "seen")}
    here={here}
    ids={ids}
    names={ids}
    run={run}
    onJump={onJump}
  />
);

const stops = () => document.querySelectorAll("[data-square][tabindex='0']");

describe("the tab stop before the reader's place is known", () => {
  it("stands on the run's first visible square", () => {
    const onJump = vi.fn();
    render(walk(undefined, onJump));
    expect(stops(), "one square takes the stop").toHaveLength(1);
    expect(stops()[0].getAttribute("data-square"), "the run's first visible square is the stop").toBe("2");
    expect(stops()[0].hasAttribute("data-off")).toBe(false);
    expect(onJump, "no letter opens on its own").not.toHaveBeenCalled();
  });

  it("moves to the reader's square when here arrives", () => {
    const onJump = vi.fn();
    const { rerender } = render(walk(undefined, onJump));
    rerender(walk(3, onJump));
    expect(stops(), "the reader's square is the only stop").toHaveLength(1);
    expect(stops()[0].getAttribute("data-square")).toBe("3");
    expect(onJump, "no letter opens on its own").not.toHaveBeenCalled();
  });
});
