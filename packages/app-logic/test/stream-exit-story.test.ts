import { describe, expect, it } from "vitest";
import { createStreamLeave, leaveSaysSomething, type StreamLeaveState } from "../src/streams/leave.js";

/** Eight unique unread rows, in stream order, top to bottom. */
const ROWS = ["alder", "birch", "cedar", "daisy", "elder", "fern", "gorse", "holly"].map((id) => ({
  id,
  unread: true,
}));
/** Rows that arrived since the visit began: they must never enter the flip set. */
const ARRIVALS = [
  { id: "arrival-one", unread: true },
  { id: "arrival-two", unread: true },
];
/** Each view draws its own read bits per id. */
const readsOf =
  (...ids: string[]) =>
  (id: string) =>
    ids.includes(id);
const view = (
  newestSeenId: string,
  bottomVisibleId: string,
  read: (id: string) => boolean,
  drove = true,
): StreamLeaveState => ({ drove, newestSeenId, bottomVisibleId, read });

/** One coin per case from the plan's seed; the low half drops the old first anchor. */
const STORY_SEED = 127;
const COINS: number[] = [];
{
  let seed = STORY_SEED;
  for (let step = 0; step < 24; step += 1) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    COINS.push(Math.floor((seed / 4294967296) * 2));
  }
}

describe("the waterline after new mail arrives and a letter is kept unread", () => {
  COINS.forEach((coin, step) => {
    const dropsFirstAnchor = coin === 0;
    const label = `seed ${STORY_SEED}, step ${step}`;
    it(`takes the first surviving anchor, step ${step}`, () => {
      const leave = createStreamLeave();
      // First visit: anchor on the first row, screen down to the fourth.
      leave.remember(view("alder", "daisy", readsOf("alder", "cedar")), ROWS);
      // Second visit: anchor on the third row, screen down to the seventh.
      leave.remember(view("cedar", "gorse", readsOf("elder")), ROWS);

      // read() answers with the union of the ids each visit read inside its interval.
      for (const id of ["alder", "cedar", "elder"]) expect(leave.read(id), label).toBe(true);
      for (const id of ["birch", "daisy", "fern", "holly", "arrival-one", "arrival-two"])
        expect(leave.read(id), label).toBe(false);

      const order = [
        ...ARRIVALS,
        ...(dropsFirstAnchor ? [] : [ROWS[0]]),
        ROWS[1],
        ROWS[2],
        // The old fourth was read while away: no longer unread.
        { ...ROWS[3], unread: false },
        ROWS[4],
        ROWS[5],
        ROWS[6],
        ROWS[7],
      ];
      // The old third stays unread on purpose: the take predicate keeps it.
      const commit = leave.take(order, (id) => id === "cedar");
      expect(commit, label).toEqual({
        upToId: dropsFirstAnchor ? "cedar" : "alder",
        messageIds: dropsFirstAnchor ? ["elder"] : ["alder", "elder"],
      });
    });
  });

  it("a second take of the same visit writes nothing and forgets every read", () => {
    const leave = createStreamLeave();
    leave.remember(view("alder", "daisy", readsOf("alder", "cedar")), ROWS);
    leave.remember(view("cedar", "gorse", readsOf("elder")), ROWS);
    expect(leave.take(ROWS, () => false)).toEqual({
      upToId: "alder",
      messageIds: ["alder", "cedar", "elder"],
    });
    expect(leave.take(ROWS, () => false)).toBeNull();
    for (const row of [...ARRIVALS, ...ROWS]) expect(leave.read(row.id)).toBe(false);
  });

  it("leaves the waterline where it stands when no hand drove the visit", () => {
    const leave = createStreamLeave();
    leave.remember(view("alder", "daisy", readsOf("alder", "cedar"), false), ROWS);
    leave.remember(view("cedar", "gorse", readsOf("elder"), false), ROWS);
    expect(leave.read("alder")).toBe(false);
    expect(leave.take(ROWS, () => false)).toBeNull();
  });

  it("says nothing when an unchanged line flips an empty set", () => {
    const leave = createStreamLeave();
    // Driven, but nothing was read inside the interval: the flip set comes out empty.
    leave.remember(
      view("birch", "daisy", () => false),
      ROWS,
    );
    const commit = leave.take(ROWS, () => false);
    if (!commit) throw new Error("the driven visit should still write its line");
    expect(commit).toEqual({ upToId: "birch", messageIds: [] });
    expect(leaveSaysSomething(commit, commit.upToId)).toBe(false);
    expect(leaveSaysSomething(commit, "alder")).toBe(true);
  });
});
