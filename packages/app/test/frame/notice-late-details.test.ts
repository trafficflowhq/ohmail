/**
 * A retained More press whose notice has already left: the feed then posts a different notice under the same
 * kind, and the stale press must not open that new notice's details on its own. The new notice opens only
 * when its own current press happens.
 */
import { describe, expect, it } from "vitest";
import type { FrameNotice } from "../../src/frame/contract.js";
import { createNoticeStore } from "../../src/frame/notice-store.js";

const offline = (title: string, rows: readonly string[]): FrameNotice => ({
  kind: "offline",
  title,
  more: { label: "More", rows },
});

describe("a late More press after its notice leaves", () => {
  it("a retained press cannot arm the dialog for a later notice of the same kind", () => {
    const store = createNoticeStore();
    store.post("late feed", [offline("title A", ["row A"])]);
    const retained = store.read()[0].acts![0].onPress;
    store.post("late feed", []);
    retained();
    store.post("late feed", [offline("title B", ["row B"])]);
    expect(store.readMore()).toBeNull();
    // The stale press stays stale: with the new notice in the feed it still opens nothing.
    retained();
    expect(store.readMore()).toBeNull();
  });

  it("pressing the new notice's own current More opens its details", () => {
    const store = createNoticeStore();
    store.post("late feed", [offline("title A", ["row A"])]);
    store.read()[0].acts![0].onPress();
    store.post("late feed", []);
    store.post("late feed", [offline("title B", ["row B"])]);
    store.read()[0].acts![0].onPress();
    expect(store.readMore()?.title).toBe("title B");
    expect(store.readMore()?.rows).toEqual(["row B"]);
  });
});
