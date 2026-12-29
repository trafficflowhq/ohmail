/** @vitest-environment jsdom */
/**
 * THE HELD TIP FOLLOWS ITS LETTER: when a letter arrives before the square a finger holds, the list shifts
 * and the square index the DOM carried in the last commit names another letter. The id on the square names
 * its tip in the list as it stands now, so the tip stays on its own letter, and goes when that letter is
 * gone from the list. Without ids the index is all there is and stands as it was.
 */
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReadSquares } from "../../src/mail/index.js";

const held = vi.hoisted(() => ({ anchor: null as HTMLElement | null }));

vi.mock("../../src/mail/Lists/square-tip.js", async (original) => ({
  ...(await original<typeof import("../../src/mail/Lists/square-tip.js")>()),
  useSquareTip: () => ({
    anchor: held.anchor,
    enter: () => {},
    leave: () => {},
    down: () => {},
    up: () => {},
    cancel: () => {},
    showForFocus: () => {},
    suppressClick: () => false,
  }),
  SquareTip: ({ children }: { anchor: HTMLElement; children: ReactNode }) => (
    <span role="tooltip">{children}</span>
  ),
}));

afterEach(() => {
  cleanup();
  held.anchor = null;
});

const squares = (n: number) => Array.from({ length: n }, () => "seen" as const);
const tip = () => screen.getByRole("tooltip").textContent;

describe("the tip while the list changes under a held square", () => {
  it("a letter arriving before the held one leaves the tip on its own letter, and it goes with the letter", () => {
    const onJump = vi.fn();
    const view = render(
      <ReadSquares
        axis="head"
        squares={squares(2)}
        label="2 letters"
        ids={["letter-a", "letter-b"]}
        names={["first letter", "second letter"]}
        tips={["the first tip", "the second tip"]}
        onJump={onJump}
      />,
    );
    held.anchor = document.querySelector<HTMLElement>('[data-message-id="letter-b"]');
    expect(held.anchor, "the second square carries its id").not.toBeNull();
    view.rerender(
      <ReadSquares
        axis="head"
        squares={squares(3)}
        label="3 letters"
        ids={["letter-x", "letter-a", "letter-b"]}
        names={["zeroth letter", "first letter", "second letter"]}
        tips={["the zeroth tip", "the first tip", "the second tip"]}
        onJump={onJump}
      />,
    );
    expect(tip(), "the held square keeps its own tip").toBe("the second tip");
    view.rerender(
      <ReadSquares
        axis="head"
        squares={squares(2)}
        label="2 letters"
        ids={["letter-x", "letter-a"]}
        names={["zeroth letter", "first letter"]}
        tips={["the zeroth tip", "the first tip"]}
        onJump={onJump}
      />,
    );
    expect(screen.queryByRole("tooltip"), "gone with its letter").toBeNull();
  });

  it("without ids the square index still names the tip", () => {
    const view = render(
      <ReadSquares
        axis="head"
        squares={squares(2)}
        label="2 letters"
        tips={["the first tip", "the second tip"]}
      />,
    );
    held.anchor = document.querySelectorAll<HTMLElement>("[data-square]")[1] ?? null;
    expect(held.anchor, "the second square stands").not.toBeNull();
    view.rerender(
      <ReadSquares
        axis="head"
        squares={squares(2)}
        label="2 letters"
        tips={["the first tip", "the second tip, new"]}
      />,
    );
    expect(tip()).toBe("the second tip, new");
  });

  it("without ids a held square that left the list has no tip", () => {
    const two = { axis: "head" as const, label: "letters" };
    const view = render(
      <ReadSquares {...two} squares={squares(2)} tips={["the first tip", "the second tip"]} />,
    );
    held.anchor = document.querySelectorAll<HTMLElement>("[data-square]")[1] ?? null;
    view.rerender(<ReadSquares {...two} squares={squares(2)} tips={["the first tip", "the second tip"]} />);
    expect(tip()).toBe("the second tip");
    view.rerender(<ReadSquares {...two} squares={squares(1)} tips={["the first tip"]} />);
    expect(screen.queryByRole("tooltip"), "gone with its square").toBeNull();
  });
});
