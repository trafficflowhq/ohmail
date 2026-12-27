/** A held arrow resizes the meeting once: repeats of Alt+Arrow change nothing more until the key starts again. */
/** @vitest-environment jsdom */
import { expect, it, vi } from "vitest";
import { timedResizeProps } from "../../src/calendar/view.js";

type ResizeProps = Parameters<typeof timedResizeProps>;

function pressResizeKey(
  onResizeTime: ReturnType<typeof vi.fn>,
  key: string,
  shiftKey: boolean,
  repeat: boolean,
) {
  const target = document.createElement("button");
  const view = timedResizeProps(
    { openId: null, onResizeTime } as unknown as ResizeProps[0],
    { before: false, after: false, item: { id: "m", timeEditable: true } } as unknown as ResizeProps[1],
    { start: "Start", end: "End" },
  );
  const event = {
    altKey: true,
    key,
    shiftKey,
    ctrlKey: false,
    metaKey: false,
    repeat,
    nativeEvent: { repeat },
    currentTarget: target,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  } as unknown as Parameters<NonNullable<ReturnType<typeof timedResizeProps>["onResizeKey"]>>[0];
  view.onResizeKey?.(event);
  return { event, target };
}

it("a held alt down resizes the end once", () => {
  const onResizeTime = vi.fn();
  const presses = [false, true, true].map((repeat) =>
    pressResizeKey(onResizeTime, "ArrowDown", false, repeat),
  );
  expect(onResizeTime).toHaveBeenCalledTimes(1);
  expect(onResizeTime).toHaveBeenCalledWith("m", "end", 15, presses[0].target);
  expect(presses[0].event.preventDefault).toHaveBeenCalledTimes(1);
  expect(presses[0].event.stopPropagation).toHaveBeenCalledTimes(1);
  for (const held of presses.slice(1)) {
    expect(held.event.preventDefault).not.toHaveBeenCalled();
    expect(held.event.stopPropagation).not.toHaveBeenCalled();
  }
});

it("a held alt shift down resizes the start once", () => {
  const onResizeTime = vi.fn();
  const presses = [false, true, true].map((repeat) =>
    pressResizeKey(onResizeTime, "ArrowDown", true, repeat),
  );
  expect(onResizeTime).toHaveBeenCalledTimes(1);
  expect(onResizeTime).toHaveBeenCalledWith("m", "start", 15, presses[0].target);
  expect(presses[0].event.preventDefault).toHaveBeenCalledTimes(1);
  expect(presses[0].event.stopPropagation).toHaveBeenCalledTimes(1);
  for (const held of presses.slice(1)) {
    expect(held.event.preventDefault).not.toHaveBeenCalled();
    expect(held.event.stopPropagation).not.toHaveBeenCalled();
  }
});

it("a fresh alt up still moves the end and cancels once", () => {
  const onResizeTime = vi.fn();
  const { event, target } = pressResizeKey(onResizeTime, "ArrowUp", false, false);
  expect(onResizeTime).toHaveBeenCalledTimes(1);
  expect(onResizeTime).toHaveBeenCalledWith("m", "end", -15, target);
  expect(event.preventDefault).toHaveBeenCalledTimes(1);
  expect(event.stopPropagation).toHaveBeenCalledTimes(1);
});
