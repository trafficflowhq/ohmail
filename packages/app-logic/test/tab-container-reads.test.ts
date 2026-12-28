/** @vitest-environment jsdom */
import { describe, expect, it, vi } from "vitest";
import { tabbables } from "../src/keys/focus-dom.js";

/*
 * A shared container in the middle of the chain is asked about for every candidate below it;
 * one scan should read its style once and reuse the answer for the rest.
 */

function build() {
  const main = document.createElement("main");
  const section = document.createElement("section");
  const outer = document.createElement("div");
  const inner = document.createElement("div");
  const bar = document.createElement("div");
  main.append(section);
  section.append(outer);
  outer.append(inner);
  inner.append(bar);
  const buttons: HTMLElement[] = [];
  for (let i = 0; i < 30; i += 1) {
    const button = document.createElement("button");
    button.type = "button";
    bar.append(button);
    buttons.push(button);
  }
  const fold = document.createElement("details");
  const entry = document.createElement("summary");
  const extra = document.createElement("button");
  fold.append(entry, extra);
  bar.append(fold);
  document.body.append(main);
  return { main, bar, buttons, fold, entry, extra };
}

describe("the shared container's style", () => {
  it("one scan reads it once", () => {
    const { main, bar, buttons, entry } = build();
    try {
      const spy = vi.spyOn(window, "getComputedStyle");
      expect(tabbables(main)).toEqual([...buttons, entry]);
      expect(spy.mock.calls.filter((call) => call[0] === bar)).toHaveLength(1);
    } finally {
      vi.restoreAllMocks();
      main.remove();
    }
  });

  it("a hidden bar keeps every control out; an open fold adds its button last", () => {
    const { main, bar, buttons, fold, entry, extra } = build();
    try {
      bar.style.display = "none";
      expect(tabbables(main)).toEqual([]);
      bar.style.display = "";
      fold.open = true;
      expect(tabbables(main)).toEqual([...buttons, entry, extra]);
    } finally {
      main.remove();
    }
  });
});
