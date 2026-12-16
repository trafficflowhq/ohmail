/** @vitest-environment jsdom */
/**
 * THE CURSOR FIRST IN A STREAM (News, Receipts): a step of the keys shows its row as the cursor's at once, and the
 * stream opens the item it came to once that frame is painted. Steps made before then walk on from the row shown,
 * and only the last is opened: the items the cursor passed over are never opened in the stream.
 */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { stagedCursor, type CursorStaging } from "@ohmail/app-logic/ohbox";
import type { StreamModel } from "@ohmail/app-logic/streams";
import * as stagingHooks from "../../src/ohbox/staging.js";
import { issue, mountStreamFrame, receipt } from "./registered-world.js";
import { useStreamKeys } from "../../src/stream/keys.js";

/** A staging whose frame is painted when the test says so. */
function frames(): { staging: CursorStaging; paint: () => void } {
  const waiting: Array<() => void> = [];
  return {
    staging: {
      afterPaint(run) {
        waiting.push(run);
        return () => waiting.splice(waiting.indexOf(run) >>> 0, 1);
      },
      after(_ms, run) {
        waiting.push(run);
        return () => waiting.splice(waiting.indexOf(run) >>> 0, 1);
      },
      now: (run) => run(),
    },
    paint: () => {
      for (const run of waiting.splice(0)) run();
    },
  };
}

function streamOf(stepTo: (id: string) => void): StreamModel {
  return {
    items: ["a", "b", "c", "d"].map((id) => ({ id })),
    openId: "a",
    current: null,
    standingId: null,
    stepTo,
  } as unknown as StreamModel;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("the cursor first in a stream", () => {
  it("shows the row a step comes to at once and opens it once the frame is painted, the last of quick steps alone", () => {
    const { staging, paint } = frames();
    const staged = stagedCursor(() => staging);
    const stepTo = vi.fn();
    const model = streamOf(stepTo);
    function Keys() {
      useStreamKeys(true, document.body, model, staged);
      return null;
    }
    render(<Keys />);
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    });
    expect(staged.read(), "the row shown as the cursor's").toBe("b");
    expect(stepTo, "the stream opened the item before its row was painted").not.toHaveBeenCalled();
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "j", bubbles: true }));
    });
    expect(staged.read(), "a second step walks on from the row shown").toBe("c");
    act(paint);
    expect(stepTo.mock.calls).toEqual([["c"]]);
    expect(staged.read()).toBeNull();
  });

  it.each([
    ["reads", issue],
    ["receipts", receipt],
  ] as const)("reveals and focuses each staged row in %s before opening the item", (place, makeLetter) => {
    Element.prototype.scrollTo ??= () => {};
    const { staging, paint } = frames();
    vi.spyOn(stagingHooks, "useCursorStaging").mockReturnValue(staging);
    const letters = ["a", "b", "c", "d"].map((id, i) => makeLetter(id, 10 + i));
    const { page, address } = mountStreamFrame({ at: `#/${place}`, letters });
    const list = page.container.querySelector<HTMLDivElement>(".pl-scroll")!;
    const rows = [...list.querySelectorAll<HTMLElement>(".oh-row[data-listing][data-id]")];
    expect(rows).toHaveLength(4);
    Object.defineProperty(list, "clientHeight", { value: 80 });
    list.getBoundingClientRect = () => new DOMRect(0, 0, 200, 80);
    rows.forEach((row, i) => {
      row.getBoundingClientRect = () => new DOMRect(0, i * 40 - list.scrollTop, 200, 40);
    });
    fireEvent.click(rows[0]!);
    act(paint);
    const first = address.read();
    expect(first).toContain(`/m/${rows[0]!.dataset.id}`);
    rows[0]!.querySelector<HTMLElement>(".oh-row-open")!.focus();
    const scrolls: number[] = [];
    const focused: (Element | null)[] = [];
    for (const [i, row] of rows.entries()) {
      if (i === 0) continue;
      fireEvent.keyDown(document.activeElement!, { key: "ArrowDown", repeat: true });
      expect(row.hasAttribute("data-open")).toBe(true);
      scrolls.push(list.scrollTop);
      focused.push(document.activeElement?.parentElement ?? null);
      expect(address.read()).toBe(first);
    }
    expect(scrolls, "each highlighted row stays in view").toEqual([0, 40, 80]);
    expect(focused).toEqual(rows.slice(1));
    fireEvent.keyUp(document.activeElement!, { key: "ArrowDown" });
    act(paint);
    expect(address.read()).toContain(`/m/${rows.at(-1)!.dataset.id}`);
  });
});
