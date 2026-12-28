import { describe, expect, it } from "vitest";
import { THREAD_READ_HOLD_MS, createThreadRead, type ThreadPanel } from "../src/index.js";

const HOLD = THREAD_READ_HOLD_MS;
const view = { top: 0, bottom: 800 };
/** The sister test's tall panel: sender line 40px down, first lines 1100px down, never in view together. */
const tall = (y: number): ThreadPanel => ({
  id: "a",
  ready: true,
  height: 3000,
  first: { top: y + 40, bottom: y + 72 },
  lead: { top: y + 1100, bottom: y + 1172 },
  end: { top: y + 2900, bottom: y + 2900 },
});
const unread = (...ids: string[]): ReadonlySet<string> => new Set(ids);

/**
 * A read-to-unread turn by another device keeps the letter like Mark unread does: the first lines
 * already held are forgotten, so after a release a fresh dwell is needed before it reads again.
 */
describe("a turn to unread from another device", () => {
  it("a released letter needs a fresh dwell: showing its sender line reads nothing at once", () => {
    const r = createThreadRead();
    r.enter(0);
    // Unread, its first lines held from the first look; its sender line not seen yet, so not read yet.
    expect(r.observe([tall(-1000)], view, unread("a"), 0), "first look, dwell starts").toEqual([]);
    expect(r.observe([tall(-1000)], view, unread("a"), 700), "held for the dwell").toEqual([]);
    expect(r.observe([tall(-1000)], view, unread(), 710), "the read lands elsewhere").toEqual([]);
    expect(r.observe([tall(-1000)], view, unread("a"), 720), "another device turns it unread").toEqual([]);
    expect(r.observe([tall(-1000)], view, unread("a"), 725), "still unread").toEqual([]);
    r.release("a");
    // A later look shows only the sender line: the pre-turn hold is forgotten, so nothing reads.
    expect(r.observe([tall(0)], view, unread("a"), 730), "sender line alone reads nothing").toEqual([]);
    expect(r.observe([tall(-1000)], view, unread("a"), 740), "back at its first lines: a fresh dwell").toEqual([]);
    expect(r.observe([tall(-1000)], view, unread("a"), 740 + 699), "699ms in: still nothing").toEqual([]);
    expect(r.observe([tall(-1000)], view, unread("a"), 1440), "the fresh dwell completes").toEqual(["a"]);
  });

  it("the same sequence with an explicit keep just before the release behaves the same", () => {
    const r = createThreadRead();
    r.enter(0);
    expect(r.observe([tall(-1000)], view, unread("a"), 0), "first look, dwell starts").toEqual([]);
    expect(r.observe([tall(-1000)], view, unread("a"), 700), "held for the dwell").toEqual([]);
    expect(r.observe([tall(-1000)], view, unread(), 710), "the read lands elsewhere").toEqual([]);
    r.keepUnread("a"); // the explicit keep, just before the release
    expect(r.observe([tall(-1000)], view, unread("a"), 720), "still unread").toEqual([]);
    r.release("a");
    expect(r.observe([tall(0)], view, unread("a"), 730), "sender line alone reads nothing").toEqual([]);
    expect(r.observe([tall(-1000)], view, unread("a"), 740), "back at its first lines: a fresh dwell").toEqual([]);
    expect(r.observe([tall(-1000)], view, unread("a"), 740 + 699), "699ms in: still nothing").toEqual([]);
    expect(r.observe([tall(-1000)], view, unread("a"), 1440), "the fresh dwell completes").toEqual(["a"]);
  });
});