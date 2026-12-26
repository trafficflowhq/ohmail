// @vitest-environment jsdom
/**
 * WHEN THE FOCUSED VERB FOLDS, MORE TAKES THE FOCUS: a keyboard person standing on a verb that the fitting hides
 * must not be left on a button no one can see; More is the place that verb went, so it answers the next key.
 * A verb that stays keeps its focus.
 */
import { describe, expect, it } from "vitest";
import { fitPanel } from "../../src/mail/Reading/fit-panel.js";

/* One room: too little for the foldable verb while it stands, enough once it hides. */
function build(): HTMLElement {
  const wrap = document.createElement("div");
  const bar = document.createElement("div");
  wrap.append(bar);
  const keep = document.createElement("button");
  keep.dataset.rank = "0";
  const move = document.createElement("button");
  move.dataset.rank = "3";
  move.dataset.id = "move";
  const more = document.createElement("button");
  more.dataset.more = "";
  more.hidden = true;
  bar.append(keep, move, more);
  Object.defineProperty(wrap, "clientWidth", { value: 80 });
  Object.defineProperty(bar, "scrollWidth", { get: () => (move.hidden ? 75 : 100) });
  document.body.append(wrap);
  return wrap;
}

describe("focus when the panel folds", () => {
  it("moves focus to More when the verb it stood on folds away", () => {
    const wrap = build();
    try {
      const move = wrap.querySelector<HTMLElement>("[data-id=move]") as HTMLElement;
      const more = wrap.querySelector<HTMLElement>("[data-more]") as HTMLElement;
      move.focus();
      expect(fitPanel(wrap)).toEqual(["move"]);
      expect(move.hidden).toBe(true);
      expect(more.hidden).toBe(false);
      expect(document.activeElement).toBe(more);
    } finally {
      wrap.remove();
    }
  });

  it("keeps focus where the verb stands", () => {
    const wrap = build();
    try {
      const keep = wrap.querySelector<HTMLElement>("[data-rank=0]") as HTMLElement;
      keep.focus();
      fitPanel(wrap);
      expect(document.activeElement).toBe(keep);
    } finally {
      wrap.remove();
    }
  });
});
