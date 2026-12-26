/** @vitest-environment jsdom */
import { describe, expect, it, vi } from "vitest";
import type { OhmailEngine } from "@ohmail/client-engine";
import {
  deliverAll,
  type DeliverableFile,
  type FileShell,
  type SaveRefusal,
} from "../../src/reader/attachments.js";

// The draws below come from this seeded step; a failure names it so the round can be found.
const SEED = 101;
let cursor = SEED;

const drawOf = (n: number): number => {
  cursor = (Math.imul(cursor, 1664525) + 1013904223) >>> 0;
  return Math.floor((cursor / 4294967296) * n);
};

const CHOICES: ReadonlyArray<true | SaveRefusal> = [true, "not-saved", "no-downloads-folder"];
const FORCED: ReadonlyArray<true | SaveRefusal> = [true, "not-saved", "no-downloads-folder"];

interface SaveCall {
  id: string;
  filename: string;
}

interface Tracker {
  calls: SaveCall[];
  active: number;
  peak: number;
}

const trackerStart = (): Tracker => ({ calls: [], active: 0, peak: 0 });

const filesOf = (round: number): DeliverableFile[] =>
  Array.from({ length: 6 }, (_, i) => ({
    messageId: `letter-of-${round}`,
    attachmentId: `part-${round}-${i}`,
    filename: i % 2 === 0 ? "note.pdf" : "foto.png",
  }));

const outcomesByRound: Array<Array<true | SaveRefusal>> = [];
for (let round = 0; round < 12; round += 1) {
  const outcomes: Array<true | SaveRefusal> = [];
  for (let i = 0; i < 6; i += 1)
    outcomes.push(i < FORCED.length ? FORCED[i]! : CHOICES[drawOf(CHOICES.length)]!);
  outcomesByRound.push(outcomes);
}

// A stand-in engine: it calls the third argument and awaits it, as the real one does.
const fakeEngine = (): Pick<OhmailEngine, "deliverAttachment"> => ({
  deliverAttachment: async <T>(
    _messageId: string,
    _attachmentId: string,
    deliver: (item: never) => Promise<T> | T,
    opts?: { after?: Promise<unknown> },
  ): Promise<T | undefined> => {
    await opts?.after;
    return deliver({} as never);
  },
});

const shellReturning = (outcome: (id: string) => true | SaveRefusal, tracker: Tracker): FileShell => ({
  save: async (attachmentId, filename) => {
    tracker.active += 1;
    tracker.peak = Math.max(tracker.peak, tracker.active);
    tracker.calls.push({ id: attachmentId, filename });
    await Promise.resolve();
    tracker.active -= 1;
    return outcome(attachmentId);
  },
});

describe("a set of attachments saved in one pass, then the failed ones again", () => {
  it("keeps the id and filename order, saves one at a time, counts the landed files and each refusal in order", async () => {
    cursor = SEED;
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    try {
      for (let round = 0; round < 12; round += 1) {
        const files = filesOf(round);
        const outcomes = outcomesByRound[round];
        const byId = new Map(files.map((f, i) => [f.attachmentId, outcomes[i]!]));
        const tracker = trackerStart();
        const refusals: SaveRefusal[] = [];
        const saved = await deliverAll(
          fakeEngine(),
          shellReturning((id) => byId.get(id)!, tracker),
          files,
          document,
          (why) => refusals.push(why),
        );
        expect(tracker.calls, `seed ${SEED}, round ${round}`).toEqual(
          files.map((f) => ({ id: f.attachmentId, filename: f.filename })),
        );
        expect(tracker.peak, `seed ${SEED}, round ${round}`).toBe(1);
        expect(saved, `seed ${SEED}, round ${round}`).toBe(outcomes.filter((o) => o === true).length);
        expect(refusals, `seed ${SEED}, round ${round}`).toEqual(
          outcomes.filter((o): o is SaveRefusal => o !== true),
        );
      }
    } finally {
      clickSpy.mockRestore();
    }
  });

  it("retries just the refused files in their order, all landing, with no new refusal and six saved in all", async () => {
    cursor = SEED;
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    try {
      for (let round = 0; round < 12; round += 1) {
        const files = filesOf(round);
        const outcomes = outcomesByRound[round];
        const byId = new Map(files.map((f, i) => [f.attachmentId, outcomes[i]!]));
        const first = trackerStart();
        const refusalsFirst: SaveRefusal[] = [];
        const savedFirst = await deliverAll(
          fakeEngine(),
          shellReturning((id) => byId.get(id)!, first),
          files,
          document,
          (why) => refusalsFirst.push(why),
        );
        const refusedFiles = files.filter((_, i) => outcomes[i] !== true).map((f) => ({ ...f, retry: true }));
        const second = trackerStart();
        const refusalsSecond: SaveRefusal[] = [];
        const savedSecond = await deliverAll(
          fakeEngine(),
          shellReturning(() => true, second),
          refusedFiles,
          document,
          (why) => refusalsSecond.push(why),
        );
        expect(
          second.calls.map((c) => c.id),
          `seed ${SEED}, round ${round}`,
        ).toEqual(refusedFiles.map((f) => f.attachmentId));
        expect(refusalsSecond, `seed ${SEED}, round ${round}`).toEqual([]);
        expect(savedFirst + savedSecond, `seed ${SEED}, round ${round}`).toBe(6);
      }
      expect(clickSpy).not.toHaveBeenCalled();
    } finally {
      clickSpy.mockRestore();
    }
  });
});
