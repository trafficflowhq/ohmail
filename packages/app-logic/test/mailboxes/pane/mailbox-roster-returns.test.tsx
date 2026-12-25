/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { NONE } from "../../../src/mailboxes/pane/calls.js";
import type { Refusal } from "../../../src/mailboxes/connect/types.js";
import type { MailboxRow } from "../../../src/mailboxes/pane/types.js";
import { useMailboxes } from "../../../src/mailboxes/pane/use-mailboxes.js";

type Fixture =
  | { readonly ok: true; readonly value: readonly MailboxRow[] }
  | { readonly ok: false; readonly refusal: Refusal };

function refusal(status: number, code: string): Refusal {
  return { status, code, message: "", details: {} } as unknown as Refusal;
}

// Synthetic connected rows, cast as the sister test casts; null stamps keep the tick from counting.
function row(id: string, messageCount?: number): MailboxRow {
  const facts = { id, status: "connected", lastSyncAt: null, initialImportCompletedAt: null };
  return (messageCount === undefined ? facts : { ...facts, messageCount }) as unknown as MailboxRow;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

for (const seed of [50, 51]) {
  it(`the newest read keeps the roster and the stale reply stays behind it (seed ${seed})`, async () => {
    vi.useFakeTimers();
    let state = seed;
    const drawn = (choices: number): number => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return Math.floor((state / 4294967296) * choices);
    };

    const pending: Array<(answer: Fixture) => void> = [];
    const list = vi.fn((_ask: { counts: boolean }): Promise<Fixture> => {
      return new Promise((resolve) => {
        pending.push(resolve);
      });
    });
    const { result, unmount } = renderHook(() =>
      useMailboxes({ wire: { list, allowance: NONE }, hidden: () => false }),
    );

    let expected: { readonly id: string; readonly count: number | undefined }[] = [];
    let refusalShown: Refusal | null = null;

    function shows(context: string): void {
      const got = {
        rows: result.current.rows?.map((m) => ({ id: m.id, count: m.messageCount })) ?? null,
        refused: result.current.refused,
      };
      try {
        expect(got).toEqual({ rows: expected, refused: refusalShown });
      } catch (cause) {
        throw new Error(`${context}\n${cause instanceof Error ? cause.message : String(cause)}`);
      }
    }

    const settle = async (index: number, answer: Fixture, press: Promise<unknown>): Promise<void> => {
      await act(async () => {
        pending[index]?.(answer);
        await press;
      });
    };

    // The pane opens with one counted read: oak holds seven, elm none.
    await act(async () => {
      pending[0]?.({ ok: true, value: [row("oak", 7), row("elm", 0)] });
    });
    expected = [
      { id: "oak", count: 7 },
      { id: "elm", count: 0 },
    ];
    shows(`seed ${seed}: the opening read`);

    for (let step = 0; step < 32; step += 1) {
      const stale: Fixture =
        drawn(2) === 0
          ? { ok: true, value: [row("cedar", 99)] }
          : { ok: false, refusal: refusal(502, "unreachable") };
      let newer: Fixture;
      if (step === 0) {
        // Forced first: the rows come back reversed, without counts, so both counts carry.
        newer = { ok: true, value: [row("elm"), row("oak")] };
      } else if (step === 1) {
        newer = { ok: false, refusal: refusal(503, "offline") };
      } else if (step === 2) {
        newer = { ok: true, value: [row("oak")] };
      } else if (step === 3) {
        // Step three: elm returns without a count and, having left the list before, shows none.
        newer = { ok: true, value: [row("oak"), row("elm")] };
      } else if (drawn(2) === 0) {
        newer = { ok: false, refusal: refusal(503, "offline") };
      } else {
        const order = drawn(4);
        const members: string[] =
          order === 0 ? ["oak", "elm"] : order === 1 ? ["elm", "oak"] : order === 2 ? ["oak"] : ["elm"];
        const snapshot = members.map((id) => {
          const kind = drawn(3);
          if (kind === 0) return row(id);
          if (kind === 1) return row(id, 0);
          return row(id, 1 + drawn(20));
        });
        newer = { ok: true, value: snapshot };
      }

      const base = pending.length;
      const olderPress = result.current.refresh();
      const newerPress = result.current.refresh();

      await settle(base + 1, newer, newerPress);
      if (newer.ok) {
        const had = new Map<string, number | undefined>(expected.map((r) => [r.id, r.count]));
        expected = newer.value.map((m) => ({
          id: m.id,
          // An omitted count carries from the row before, by id alone; an explicit zero wins.
          count: m.messageCount !== undefined ? m.messageCount : had.get(m.id),
        }));
        refusalShown = null;
      } else {
        refusalShown = newer.refusal;
      }
      shows(`seed ${seed}, step ${step}: after the newer read`);

      await settle(base, stale, olderPress);
      shows(`seed ${seed}, step ${step}: after the stale reply`);
    }
    expect(list).toHaveBeenCalledTimes(65);
    unmount();
  });
}
