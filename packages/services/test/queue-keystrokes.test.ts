import { describe, expect, it } from "vitest";
import { createSearchGate, type SearchTicket } from "../src/search-gate.js";
import { ServiceError } from "../src/errors.js";

/**
 * Typing questions one after another with the pool's one slot held by another account: each new question replaces the
 * previous one, and when the slot frees up only the newest search runs. The per-account index must not lose the
 * mapping when the replacement removes the last waiting entry.
 */

const KEYPATH = ["a", "ab", "abc", "abcd"];

/** A settled search's caller view: its question once the work has released the slot. */
const outcome =
  (question: string) =>
  (ticket: SearchTicket): string => {
    ticket.done();
    return question;
  };

/** A refused search's caller view: the fault's code. */
const fault = (err: unknown): string => (err instanceof ServiceError ? err.code : "some other fault");

describe("typing questions into a busy pool", () => {
  for (const length of [1, 2, 3, 4]) {
    it(`typing ${length} keystrokes leaves one running and one queued until the slot frees`, async () => {
      const gate = createSearchGate({ running: 1, waitMs: 5_000 });
      const holder = await gate.enter({ accountId: "b", question: "holder", replaces: true });
      const questions = KEYPATH.slice(0, length);
      const settled = questions.map((question) =>
        gate
          .enter({ accountId: "a", question, replaces: true, scope: "typing" })
          .then(outcome(question), fault),
      );
      expect(gate.census(), "the holder runs, only the newest question waits").toEqual({
        running: 1,
        queued: 1,
      });
      holder.done();
      expect(await Promise.all(settled)).toEqual([
        ...questions.slice(0, -1).map(() => "search_superseded"),
        questions[questions.length - 1] as string,
      ]);
      expect(gate.census()).toEqual({ running: 0, queued: 0 });
    });
  }
});