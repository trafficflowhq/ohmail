/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDeleteUndo, UNDO_MS } from "@ohmail/app-logic/press/delete-undo";
import { LATE_ANSWER_MS, sayIfLate } from "@ohmail/app-logic/press/undo-window";
import en from "../messages/en.json";

/**
 * A CONFIRMATION COMES WHEN THE ACT IS DONE, OR NOT AT ALL. After many deletes the server's answers
 * queue up, and "Moved to Trash." used to appear up to a minute after the press, over whatever the
 * person was doing by then. The press already said "Moving to Trash…"; a late answer adds nothing.
 * A seam with no sentence at the press says plainly that the act is still running.
 */

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
});

function deleting() {
  let now = 1_000_000;
  const said: string[] = [];
  let answer: (() => void) | null = null;
  const queue = createDeleteUndo({
    scope: null,
    mutate: () => new Promise((resolve) => { answer = () => resolve({ status: "confirmed" }); }),
    toast: (msg) => { said.push(msg); },
    copy: {
      pending: en.ohbox.toastMovingToTrash,
      deleted: en.ohbox.toastDeleted,
      undo: en.screener.toastUndo,
      undone: en.ohbox.deleteUndone,
      failed: en.ohbox.deleteFailed,
      noUndo: en.session.noUndoHere,
    },
    onHeld: () => {},
    refusal: () => null,
    now: () => now,
    pressId: () => "press-1",
  });
  return {
    queue,
    said,
    later: (ms: number) => { now += ms; },
    answer: () => answer!(),
  };
}

const flush = async () => { for (let i = 0; i < 4; i++) await Promise.resolve(); };

describe("Moved to Trash", () => {
  it("is said when the server answers at once", async () => {
    const d = deleting();
    d.queue.remove({ id: "m1", mailboxId: "mb1" });
    vi.advanceTimersByTime(UNDO_MS);
    d.answer();
    await flush();
    expect(d.said).toEqual([en.ohbox.toastMovingToTrash, en.ohbox.toastDeleted]);
  });

  it("is not said when the answer comes long after the press", async () => {
    const d = deleting();
    d.queue.remove({ id: "m1", mailboxId: "mb1" });
    vi.advanceTimersByTime(UNDO_MS);
    d.later(LATE_ANSWER_MS + 50_000);
    d.answer();
    await flush();
    expect(d.said).toEqual([en.ohbox.toastMovingToTrash]);
  });
});

describe("a press with no sentence of its own until its answer", () => {
  it("says it is still running when the answer is late, and nothing when it is prompt", async () => {
    let still = 0;
    let prompt!: () => void;
    const quick = sayIfLate(new Promise<void>((resolve) => { prompt = resolve; }), () => { still += 1; });
    prompt();
    await quick;
    vi.advanceTimersByTime(LATE_ANSWER_MS * 2);
    expect(still).toBe(0);

    void sayIfLate(new Promise<void>(() => {}), () => { still += 1; });
    vi.advanceTimersByTime(LATE_ANSWER_MS - 1);
    expect(still).toBe(0);
    vi.advanceTimersByTime(1);
    expect(still).toBe(1);
  });
});
