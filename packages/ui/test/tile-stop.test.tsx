/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChoiceTiles, type ChoiceTile } from "../src/base/index.js";

afterEach(cleanup);

const letters: ChoiceTile<"a" | "b" | "c">[] = [
  { value: "a", label: "A" },
  { value: "b", label: "B" },
  { value: "c", label: "C" },
];

const swapped: ChoiceTile<"a" | "b" | "c">[] = [
  { value: "b", label: "B" },
  { value: "a", label: "A" },
  { value: "c", label: "C" },
];

describe("ChoiceTiles keyboard stop", () => {
  const tiles = () => screen.getAllByRole("button");
  /** The tab index of every tile, in order. */
  const tabs = () => tiles().map((tile) => tile.tabIndex);
  /** The words of the tiles Tab stops on. */
  const stops = () =>
    tiles()
      .filter((tile) => tile.tabIndex === 0)
      .map((tile) => tile.textContent);
  /** Puts the keys on the tile with the given word; act so the group hears the focus. */
  const focusTile = (word: string) => {
    const tile = tiles().find((button) => button.textContent === word);
    if (!tile) throw new Error(`no tile with the word ${word}`);
    act(() => tile.focus());
  };

  it("gives the stop to the taken tile when the focused one is taken away", () => {
    const onChange = vi.fn();
    const drawn = render(<ChoiceTiles label="Names" options={letters} value="b" onChange={onChange} />);
    expect(tabs()).toEqual([-1, 0, -1]);
    focusTile("C");
    drawn.rerender(<ChoiceTiles label="Names" options={letters.slice(0, 2)} value="b" onChange={onChange} />);
    expect(tabs()).toEqual([-1, 0]);
    expect(stops()).toEqual(["B"]);
  });

  it("with none taken, the first tile keeps the stop when the focused one is taken away", () => {
    const drawn = render(<ChoiceTiles label="Names" options={letters} value={null} />);
    focusTile("C");
    drawn.rerender(<ChoiceTiles label="Names" options={letters.slice(0, 2)} value={null} />);
    expect(tabs()).toEqual([0, -1]);
    expect(stops()).toEqual(["A"]);
  });

  it("holds the stop on the focused tile through a re-order; the arrows take none; leaving restores it", () => {
    const onChange = vi.fn();
    const drawn = render(<ChoiceTiles label="Names" options={letters} value={null} onChange={onChange} />);
    focusTile("B");
    drawn.rerender(<ChoiceTiles label="Names" options={swapped} value={null} onChange={onChange} />);
    expect(stops()).toEqual(["B"]);
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    expect(document.activeElement).toBe(tiles()[1]);
    expect(onChange).not.toHaveBeenCalled();
    expect(stops()).toEqual(["A"]);
    fireEvent.blur(document.activeElement!, { relatedTarget: document.body });
    expect(stops()).toEqual(["B"]);
  });
});
