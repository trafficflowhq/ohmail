/**
 * WHAT THE TEST ASKS: arrow presses that come before a frame is drawn each move the column. WebKit measures the old
 * track until then, so a step that starts from the measured width alone loses all presses but one.
 */
/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ColumnHandle } from "../../src/mail/Shell/ColumnHandle.js";

let frames: FrameRequestCallback[] = [];
beforeEach(() => {
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => frames.push(run));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    frames[id - 1] = () => {};
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const draw = () => {
  for (const run of frames.splice(0)) run(0);
};

function show(track: number) {
  const target = document.createElement("section");
  target.getBoundingClientRect = () => ({ width: track }) as DOMRect;
  const asked: number[] = [];
  render(
    <ColumnHandle
      column="list"
      label="List width"
      value={420}
      min={320}
      max={640}
      resizeTarget={{ current: target }}
      onChange={(width) => asked.push(width)}
    />,
  );
  return { asked, handle: screen.getByRole("separator") };
}

it("moves the column with every press before the next frame", () => {
  const { asked, handle } = show(420);
  for (let press = 0; press < 3; press += 1) fireEvent.keyDown(handle, { key: "ArrowRight" });
  fireEvent.keyDown(handle, { key: "ArrowLeft" });
  expect(asked).toEqual([436, 452, 468, 452]);
});

it("steps from the drawn track again once it is drawn, so a column held back by its room turns at once", () => {
  const { asked, handle } = show(420);
  fireEvent.keyDown(handle, { key: "ArrowRight" });
  fireEvent.keyDown(handle, { key: "ArrowRight" });
  draw();
  draw();
  fireEvent.keyDown(handle, { key: "ArrowLeft" });
  expect(asked).toEqual([436, 452, 404]);
});
