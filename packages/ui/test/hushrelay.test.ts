/** @vitest-environment jsdom */
/**
 * A finish that lands after its move was replaced says nothing: a report whose hush was overtaken
 * by a reduced-motion arrival is already back by then and must not be told it is gone.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { animate } from "../src/motion/motion.js";

type Fake = EventTarget & {
  cancel: ReturnType<typeof vi.fn>;
  keyframes: Keyframe[];
  options: KeyframeAnimationOptions;
};
const made: Fake[] = [];
let el: HTMLDivElement;

beforeEach(() => {
  made.length = 0;
  document.body.innerHTML = "";
  el = document.body.appendChild(document.createElement("div"));
  el.style.setProperty("--d-hush", "100ms");
  el.style.setProperty("--d-in", "100ms");
  /* No matchMedia in jsdom: reduced motion comes only from data-rm on the element. */
  el.animate = ((keyframes: Keyframe[], options: KeyframeAnimationOptions) => {
    const target = Object.assign(new EventTarget(), { cancel: vi.fn(), keyframes, options });
    made.push(target);
    return target as unknown as Animation;
  }) as Element["animate"];
});

describe("a finish that lands late", () => {
  it("on a hush an arrival replaced stays silent to the report", () => {
    const gone = vi.fn();
    const returned = vi.fn();
    animate(el, "hush", { onDone: gone });
    el.setAttribute("data-rm", "1");
    animate(el, "in", { onDone: returned });
    expect(returned).toHaveBeenCalledTimes(1);
    made[0].dispatchEvent(new Event("finish"));
    expect(returned).toHaveBeenCalledTimes(1);
    expect(gone).not.toHaveBeenCalled();
  });

  it("on a hush nobody replaced says gone once, and the next move cancels the held end", () => {
    const gone = vi.fn();
    animate(el, "hush", { onDone: gone });
    made[0].dispatchEvent(new Event("finish"));
    expect(gone).toHaveBeenCalledTimes(1);
    animate(el, "in");
    expect(made[0].cancel).toHaveBeenCalledTimes(1);
  });
});
