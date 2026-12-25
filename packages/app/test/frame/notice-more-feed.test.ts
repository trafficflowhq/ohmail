/**
 * Two feeds posting the same kind of notice: a press on one feed's more opens that feed's own details, not the
 * other's; a confirm reaches the feed's latest callback even when the re-post changed no face; and a feed that
 * posts nothing again takes its open details with it while the other feed still stands.
 */
import { describe, expect, it, vi } from "vitest";
import type { FrameNotice } from "../../src/frame/contract.js";
import { createNoticeStore } from "../../src/frame/notice-store.js";

const offline = (title: string, rows: readonly string[], confirm?: () => void): FrameNotice => ({
  kind: "offline",
  title,
  ...(confirm
    ? { more: { label: "More", rows, confirm: { label: "Confirm", onPress: confirm } } }
    : { more: { label: "More", rows } }),
});

describe("two feeds posting the same notice kind", () => {
  it("a press on the second feed's more opens that feed's own details", () => {
    const store = createNoticeStore();
    store.post("first feed", [offline("title A", ["row A"])]);
    store.post("second feed", [offline("title B", ["row B"])]);
    store.read()[1].acts![0].onPress();
    expect(store.readMore()?.title).toBe("title B");
    expect(store.readMore()?.rows).toEqual(["row B"]);
  });

  it("confirm reaches the feed's latest callback, and a feed leaving closes its own open details", () => {
    const store = createNoticeStore();
    const firstSpy = vi.fn();
    const secondSpy = vi.fn();
    const laterSpy = vi.fn();
    store.post("first feed", [offline("title A", ["row A"], firstSpy)]);
    store.post("second feed", [offline("title B", ["row B"], secondSpy)]);
    store.read()[1].acts![0].onPress();
    // The same notice again with a fresh callback: no face changed, only the callback.
    store.post("second feed", [offline("title B", ["row B"], laterSpy)]);
    store.confirmMore();
    expect(laterSpy).toHaveBeenCalledTimes(1);
    expect(secondSpy).not.toHaveBeenCalled();
    expect(firstSpy).not.toHaveBeenCalled();
    // Reopen, then that feed posts nothing: its details close while the other feed still stands.
    store.read()[1].acts![0].onPress();
    store.post("second feed", []);
    expect(store.readMore()).toBeNull();
    store.confirmMore();
    expect(laterSpy).toHaveBeenCalledTimes(1);
    expect(firstSpy).not.toHaveBeenCalled();
  });
});
