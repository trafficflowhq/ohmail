/** @vitest-environment jsdom */
/**
 * HOLDING THE WALK WITH CAPS: a held capital J or K repeats like its small letter — the letter the cursor only
 * passed over stays unselected, and only the last letter is committed.
 */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { stagedCursor, type CursorStaging, type Step } from "@ohmail/app-logic/ohbox";
import { useStagedKeys } from "../../src/ohbox/staging.js";

/** A staging whose frames never paint; only `now` completes a selection, and it runs at once. */
const staging: CursorStaging = {
  afterPaint: () => () => {},
  after: () => () => {},
  now: (run) => run(),
};

afterEach(cleanup);

describe("holding the walk with a capital letter", () => {
  it.each([
    ["a capital J walks down", "J", 1 as Step],
    ["a capital K walks up", "K", -1 as Step],
  ])("a held %s skips the letter it passed over", (_what, key, step) => {
    const commits: string[] = [];
    const cursor = stagedCursor(() => staging);
    const { unmount } = renderHook(() => useStagedKeys(cursor, () => document));
    cursor.stage("a", () => commits.push("a"), step);
    window.dispatchEvent(new KeyboardEvent("keydown", { key, repeat: true }));
    cursor.stage("b", () => commits.push("b"), step);
    cursor.flush();
    expect(commits).toEqual(["b"]);
    unmount();
  });

  it("a shifted step key still completes the staged letter at once", () => {
    const commits: string[] = [];
    const cursor = stagedCursor(() => staging);
    const { unmount } = renderHook(() => useStagedKeys(cursor, () => document));
    cursor.stage("a", () => commits.push("a"), 1);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "J", shiftKey: true }));
    expect(commits).toEqual(["a"]);
    unmount();
  });
});
