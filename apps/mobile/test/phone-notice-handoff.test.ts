/** @vitest-environment jsdom */
/**
 * A phone can answer a later arrival before an earlier one. Every result and preview stays attached to its own
 * request, however late the answers come or whether some are refused.
 */
import { describe, expect, it } from "vitest";
import { BridgeRefused, type Bridge } from "../web/src/bridge";
import type { MailNoticeDetails, Notice, NoticeTaken } from "../web/src/engine-package";
import { phoneNoticeEmitter } from "../web/src/notice-emitter";

/** The sister recording bridge, with one deferred promise per request, settled only when the test says so. */
function recordingBridge() {
  const asked: { kind: string; ask: unknown }[] = [];
  const pending: { post: () => void; refuse: (why: Error) => void }[] = [];
  const bridge: Pick<Bridge, "request"> = {
    request: ((kind: string, ask: unknown) => {
      asked.push({ kind, ask });
      let post!: () => void;
      let refuse!: (why: Error) => void;
      const answer = new Promise<unknown>((resolve, reject) => {
        post = () => resolve({ notice: "posted" });
        refuse = reject;
      });
      pending.push({ post, refuse });
      return answer;
    }) as Bridge["request"],
  };
  return { bridge, asked, pending };
}

/** One draw of the rule's own arithmetic, continuing from the seed. */
function drawFrom(state: { s: number }): number {
  state.s = (Math.imul(state.s, 1664525) + 1013904223) >>> 0;
  return state.s;
}

/** One call the page makes: its index, what post returned, and the ask it must have reached (null: it must not). */
type Call = { index: number; take: void | NoticeTaken; want: Record<string, unknown> | null };

/** One burst: the three opening calls, then three drawn ones, exactly as the plan spells them. */
function burst(seed: number, turn: number) {
  const state = { s: seed };
  const { bridge, asked, pending } = recordingBridge();
  const emitter = phoneNoticeEmitter(bridge, ["ohbox", "screener"]);
  if (emitter === "none") throw new Error(`seed ${seed} turn ${turn}: no emitter`);
  const calls: Call[] = [];
  const add = (
    notice: Notice, current: (() => boolean) | undefined, letter: string | undefined,
    details: MailNoticeDetails | undefined, want?: Record<string, unknown>,
  ) => {
    calls.push({ index: calls.length, take: emitter.post(notice, current, letter, details), want: want ?? null });
  };

  // Every burst opens the same: one identified single arrival, one pair of arrivals, one stale call.
  const letters: string[] = [];
  const words = (which: string) => {
    const letter = `letter for the ${which} arrival of seed ${seed} turn ${turn}`;
    letters.push(letter);
    return { letter, details: { sender: `someone of the ${which} arrival`, subject: `about the ${which} arrival` } };
  };
  const first = words("first");
  add({ kind: "ohbox", count: 1 } as Notice, () => true, first.letter, first.details,
    { act: "notices.post", notice: { kind: "ohbox", count: 1 }, details: first.details });
  add({ kind: "ohbox", count: 2 } as Notice, () => true, undefined, undefined,
    { act: "notices.post", notice: { kind: "ohbox", count: 2 } });
  const stale = words("stale");
  add({ kind: "ohbox", count: 1 } as Notice, () => false, stale.letter, stale.details);

  // Three drawn calls: single without letter, single with letter, screener, or stale.
  const drawn = ["single without letter", "single with letter", "screener", "stale"];
  for (let i = 0; i < 3; i++) {
    const pick = drawFrom(state) % drawn.length;
    const word = words(drawn[pick]);
    if (pick === 0) {
      add({ kind: "ohbox", count: 1 } as Notice, () => true, undefined, undefined,
        { act: "notices.post", notice: { kind: "ohbox", count: 1 } });
    } else if (pick === 1) {
      add({ kind: "ohbox", count: 1 } as Notice, () => true, word.letter, word.details,
        { act: "notices.post", notice: { kind: "ohbox", count: 1 }, details: word.details });
    } else if (pick === 2) {
      add({ kind: "screener", count: 2 } as Notice, () => true, undefined, undefined,
        { act: "notices.post", notice: { kind: "screener", count: 2 } });
    } else {
      add({ kind: "ohbox", count: 1 } as Notice, () => false, word.letter, word.details);
    }
  }
  return { calls, asked, pending, emitter, state, letters };
}

describe("a phone answering notices out of order", () => {
  it("before any answer comes back, only the current calls reached the bridge, in order, each with its own preview", async () => {
    for (const seed of [83, 84]) {
      for (let turn = 0; turn < 8; turn++) {
        const { calls, asked, letters } = burst(seed, turn);
        const where = `seed ${seed}, turn ${turn}`;
        const want = calls.filter((call) => call.want !== null);
        for (const call of calls) {
          const at = `${where}, call ${call.index}`;
          if (call.want === null) {
            expect(await call.take, `${at}: a stale call takes nothing`).toBe(false);
          } else {
            expect(call.take, `${at}: a current call is a promise`).toBeInstanceOf(Promise);
          }
        }
        // In order, and nothing but the current calls: no letter anywhere, details only on an identified single.
        expect(asked, `${where}: the asks`).toEqual(want.map((call) => ({ kind: "act", ask: call.want })));
        for (const { ask } of asked) {
          expect(Object.keys(ask as Record<string, unknown>), `${where}: no letter field`).not.toContain("letter");
          const handed = JSON.stringify(ask);
          for (const letter of letters) {
            expect(handed, `${where}: no letter string leaves the page`).not.toContain(letter);
          }
        }
      }
    }
  });

  it("answers can come back late, the newest refused and the oldest posted, and every call still gets its own answer", async () => {
    for (const seed of [83, 84]) {
      for (let turn = 0; turn < 8; turn++) {
        const { calls, pending, emitter, state } = burst(seed, turn);
        const where = `seed ${seed}, turn ${turn}`;
        // The oldest answers posted, the newest refuses, the rest are drawn; settled in reverse order.
        const answers: ("posted" | "refused")[] = [];
        for (let i = 0; i < pending.length; i++) {
          if (i === 0) answers.push("posted");
          else if (i === pending.length - 1) answers.push("refused");
          else answers.push(drawFrom(state) % 2 === 0 ? "posted" : "refused");
        }
        for (let i = pending.length - 1; i >= 0; i--) {
          if (answers[i] === "posted") pending[i].post();
          else pending[i].refuse(new BridgeRefused("deadline"));
        }
        const expected: boolean[] = [];
        let next = 0;
        for (const call of calls) {
          if (call.want === null) expected.push(false);
          else {
            expected.push(answers[next] === "posted");
            next += 1;
          }
        }
        const got = await Promise.all(calls.map((call) => call.take));
        expect(got[0], `${where}: the oldest answer stays its own, posted`).toBe(true);
        expect(got, `${where}: each result stays with its own call`).toEqual(expected);

        // After the storm a fresh single posts as usual: the handoff is not spent.
        const after = emitter.post(
          { kind: "ohbox", count: 1 } as Notice, () => true, `letter after the storm of turn ${turn}`,
          { sender: "someone after the storm", subject: "about the way back" },
        );
        pending[pending.length - 1].post();
        expect(await after, `${where}: a later single still posts`).toBe(true);
      }
    }
  });
});