/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgendaRow } from "@ohmail/ui/calendar";
import { canvasClickHandler } from "../../src/calendar/canvas-gestures.js";

describe("the next appointment on the first click", () => {
  afterEach(cleanup);

  function setup() {
    const open = vi.fn();
    const close = vi.fn();
    const suppress = vi.fn();
    render(
      <div data-testid="canvas" onClickCapture={canvasClickHandler(true, close, suppress)}>
        <AgendaRow mark={{ kind: "outlined" }} title="Next" time="10:00" onOpen={open} />
      </div>,
    );
    return { open, close, suppress };
  }

  it("a press on the row's title reaches its row instead of closing", () => {
    const { open, close, suppress } = setup();
    fireEvent.click(screen.getByText("Next"));
    expect(open).toHaveBeenCalledTimes(1);
    expect(suppress).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
  });

  it("a repeated press on the canvas itself still closes as repeated", () => {
    const { open, close } = setup();
    fireEvent.click(screen.getByTestId("canvas"), { detail: 2 });
    expect(close).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledWith(true);
    expect(open).not.toHaveBeenCalled();
  });
});
