/**
 * Three reminder updates can reach the desktop before the first installation completes. This walks
 * every completion order and the withdrawal in one window: however a slower adapter finishes a
 * superseded installation last, the newest set stays installed, and a second take-back adds nothing.
 */
import { describe, expect, it } from "vitest";
import { aheadAlert, aheadSet, type AheadSet } from "@ohmail/client-engine";
import { desktopNoticeEmitter, type NoticeShell } from "../src/notice-emitter";

const NOW = Date.UTC(2026, 10, 16, 8, 0);
/** One account's alerts as the caller hands them; the event id tells the three updates apart. */
const setOf = (event: string): AheadSet =>
  aheadSet("mb-1", [aheadAlert({ id: event, title: "Standup", private: false, heldBack: false }, true,
    { startMs: NOW + 3_600_000, allDay: false, leadMin: 10, acts: [] })!], NOW)!;

/** The event's own id (the engine extends it with the ringing time), or null for the empty set. */
const idOf = (set: AheadSet): string | null =>
  (set.alerts.length === 1 ? set.alerts[0]!.id.split(".")[0]! : null);

interface Write {
  set: AheadSet;
  finish: () => void;
}

/** A shell whose alert writes only complete when the test finishes them, in any order. */
function queuedShell(): { shell: NoticeShell; writes: Write[]; installed: AheadSet[] } {
  const writes: Write[] = [];
  const installed: AheadSet[] = [];
  const shell: NoticeShell = {
    focused: () => false,
    post: async () => {},
    alerts: (set) =>
      new Promise<unknown>((resolve) => {
        writes.push({
          set,
          // The record of what is installed lands before the completion resolves.
          finish: () => {
            installed.push(set);
            resolve(undefined);
          },
        });
      }),
  };
  return { shell, writes, installed };
}

/** Finish one queued write, then drain the emitter's continuations twice. */
async function settle(write: Write): Promise<void> {
  write.finish();
  await Promise.resolve();
  await Promise.resolve();
}

describe("three updates before the first installation completes", () => {
  it("keeps the newest reminder set whatever order the delayed installations finish in", async () => {
    for (const seed of [85, 86]) {
      let s = seed;
      const draw = (length: number): number => {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
        return s % length;
      };
      for (let run = 0; run < 8; run += 1) {
        const { shell, writes, installed } = queuedShell();
        const emitter = desktopNoticeEmitter(shell);
        if (emitter.ahead === "none") throw new Error("the window sets no alerts ahead");
        emitter.ahead(setOf("A"));
        emitter.ahead(setOf("B"));
        emitter.ahead(setOf("C"));
        expect(writes.map((write) => idOf(write.set)), `seed ${seed} run ${run}`).toEqual(["A", "B", "C"]);
        const remaining = [0, 1, 2];
        const forced = run === 0;
        for (let turn = 0; turn < 3; turn += 1) {
          const slot = forced ? [2, 0, 1][turn]! : remaining.splice(draw(remaining.length), 1)[0]!;
          await settle(writes[slot]!);
          if (forced && turn === 1) {
            // The first repair of C is already queued while the last original (B) is unfinished.
            expect(writes.length, `seed ${seed} run ${run} turn ${turn + 1}`).toBe(4);
          }
        }
        if (forced) expect(writes.length, `seed ${seed} run ${run}`).toBe(4);
        let index = 3;
        while (index < writes.length) {
          const repair = writes[index]!;
          expect(idOf(repair.set), `seed ${seed} run ${run} repair`).toBe("C");
          expect(repair.set.scope, `seed ${seed} run ${run} repair`).toBe("mb-1");
          await settle(repair);
          index += 1;
        }
        const last = installed[installed.length - 1]!;
        expect(idOf(last), `seed ${seed} run ${run}`).toBe("C");
        expect(last.scope, `seed ${seed} run ${run}`).toBe("mb-1");
      }
    }
  });

  it("withdraws once for two take-backs and keeps the empty set after the delayed update", async () => {
    const { shell, writes, installed } = queuedShell();
    const emitter = desktopNoticeEmitter(shell);
    if (emitter.ahead === "none") throw new Error("the window sets no alerts ahead");
    emitter.ahead(setOf("A"));
    emitter.ahead(setOf("B"));
    emitter.ahead(setOf("C"));
    // The forced order: the newest set finishes first, a withdrawn one second, one repair of C follows.
    await settle(writes[2]!);
    await settle(writes[0]!);
    await settle(writes[1]!);
    let index = 3;
    while (index < writes.length) {
      expect(idOf(writes[index]!.set)).toBe("C");
      await settle(writes[index]!);
      index += 1;
    }
    emitter.ahead(setOf("A"));
    emitter.takeBack();
    emitter.takeBack();
    const added = writes.slice(4);
    expect(added.map((write) => idOf(write.set))).toEqual(["A", null]);
    // The withdrawal finishes before the delayed update; its late completion reasserts the empty set once.
    await settle(added[1]!);
    await settle(added[0]!);
    const repair = writes.slice(6);
    expect(repair).toHaveLength(1);
    expect(idOf(repair[0]!.set)).toBeNull();
    expect(repair[0]!.set.scope).toBe("mb-1");
    await settle(repair[0]!);
    const last = installed[installed.length - 1]!;
    expect(last.alerts).toHaveLength(0);
    expect(last.scope).toBe("mb-1");
  });
});