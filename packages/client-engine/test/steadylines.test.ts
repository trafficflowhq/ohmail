import { describe, expect, it } from "vitest";
import {
  THREAD_READ_HOLD_MS,
  createThreadRead,
  type ThreadPanel,
} from "../src/reader-seen-rules.js";

const H = THREAD_READ_HOLD_MS;
const view = { top: 0, bottom: 450 };
const unread = (...ids: string[]): ReadonlySet<string> => new Set(ids);

/** Sender line and first lines near the top; only the panel's height grows between looks. */
const panel = (id: string, height: number): ThreadPanel => ({
  id, ready: true, height,
  first: { top: 30, bottom: 50 },
  lead: { top: 55, bottom: 118 },
  end: null,
});

describe("a body that grows a pixel at a time", () => {
  it("heights 300, 301, 302: the spread past the slack starts the dwell over at the last look", () => {
    const r = createThreadRead();
    r.enter(0);
    expect(r.observe([panel("a", 300)], view, unread("a"), 0)).toEqual([]);
    expect(r.observe([panel("a", 301)], view, unread("a"), H / 2)).toEqual([]);
    expect(r.observe([panel("a", 302)], view, unread("a"), H)).toEqual([]);
    expect(r.due).toBe(2 * H);
    expect(r.observe([panel("a", 302)], view, unread("a"), 2 * H)).toEqual(["a"]);
  });

  it("a single pixel of growth keeps the dwell: 300 then 301 reads at the hold", () => {
    const r = createThreadRead();
    r.enter(0);
    expect(r.observe([panel("a", 300)], view, unread("a"), 0)).toEqual([]);
    expect(r.observe([panel("a", 301)], view, unread("a"), H)).toEqual(["a"]);
  });
});