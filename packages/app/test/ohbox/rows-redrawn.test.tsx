/** @vitest-environment jsdom */
/**
 * A STEP REDRAWS TWO ROWS. A press that moves the Ohbox's cursor draws again the row it goes to and the row it
 * leaves, and no other: neither while the cursor stands ahead of the selection nor when the selection follows. Every
 * row's own words are asked once a drawing (`sentTo`), so a row drawn again is a row whose words were asked again.
 */
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import type { EngineMessage } from "@ohmail/wire";
import type { CursorStaging } from "@ohmail/app-logic/ohbox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { at, beside, msg, ohbox, type Said } from "./ohbox-world.js";
import { wideWindow } from "./setup.js";

beforeEach(wideWindow);
afterEach(cleanup);

const twenty = () =>
  Array.from({ length: 20 }, (_, i) => msg({ id: `r${i}`, date: at(9, 59 - i), unread: false }));

/** The rows drawn since the count was last taken, by the letter each opens. */
function counted() {
  const drawn = new Set<string>();
  const words = beside({ marked: [], bulk: [], went: [], pulled: 0, markedAll: [] } as Said).words;
  const sentTo = (m: EngineMessage) => {
    drawn.add(m.id);
    return null;
  };
  return {
    words: { ...words, sentTo },
    take(): string[] {
      const ids = [...drawn].sort();
      drawn.clear();
      return ids;
    },
  };
}

const row = (id: string): HTMLElement =>
  screen
    .getAllByRole("button")
    .filter((button) => button.matches(".oh-row-open"))
    .map((button) => button.parentElement!)
    .find((r) => r.dataset.id === id)!;

describe("a step on the Ohbox's list", () => {
  it("redraws the row it opens and the row it leaves, and no other", () => {
    const count = counted();
    ohbox({ newForYou: twenty(), selectedId: "r3" }, { side: { words: count.words } });
    expect(row("r3").hasAttribute("data-open")).toBe(true);
    count.take();
    fireEvent.click(row("r7"));
    expect(row("r7").hasAttribute("data-open")).toBe(true);
    expect(row("r3").hasAttribute("data-open")).toBe(false);
    expect(count.take()).toEqual(["r3", "r7"]);
  });

  it("redraws only those two while the cursor stands ahead of the selection, and when the selection follows", () => {
    const count = counted();
    let paint: (() => void) | null = null;
    const staging: CursorStaging = {
      afterPaint(run) {
        paint = run;
        return () => {
          paint = null;
        };
      },
      after(_ms, run) {
        paint = run;
        return () => {
          paint = null;
        };
      },
      now: (run) => run(),
    };
    ohbox(
      { newForYou: twenty(), selectedId: "r3", cursorStaging: staging },
      { side: { words: count.words } },
    );
    count.take();
    fireEvent.click(row("r7"));
    expect(paint, "the selection waits for the frame").not.toBeNull();
    expect(row("r7").hasAttribute("data-open")).toBe(true);
    expect(row("r3").hasAttribute("data-open")).toBe(false);
    expect(count.take(), "the cursor ahead of the selection").toEqual(["r3", "r7"]);
    act(() => paint!());
    expect(row("r7").hasAttribute("data-open")).toBe(true);
    expect(row("r3").hasAttribute("data-open")).toBe(false);
    expect(count.take(), "the selection following the cursor").toEqual(["r3", "r7"]);
  });
});
