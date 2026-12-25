import { describe, expect, it, vi } from "vitest";
import { addressBook, type EntityReader } from "@ohmail/client-engine";

/**
 * The ranking must judge every entry against the instant the lookup began, not
 * against whatever the clock says when a comparison happens to run. Two
 * milliseconds after the seven-day boundary a contact that led on frequency
 * must not lose to a fresher single letter — the result must not depend on
 * how long the derivation took.
 */

const T = Date.UTC(2026, 4, 10);
const DAY = 86_400_000;
/** Just inside the seven-day window at T: one millisecond short of the boundary. */
const inside = new Date(T - 7 * DAY + 1).toISOString();

function readerOf(messages: unknown[]): EntityReader {
  return {
    get: () => undefined,
    list: <U,>(type: string): U[] => (type === "message" ? (messages as U[]) : []),
    entries: () => [],
  } as unknown as EntityReader;
}

/* Same shape as the sister test: received letters whose provider vouched, so
   both senders carry the same evidence tier and only recency and frequency differ. */
const msg = (id: string, address: string, date: string): Record<string, unknown> => ({
  id,
  folder: "INBOX",
  to: [],
  cc: [],
  date,
  authVerdict: "pass",
  from: { address, name: null },
});

const at = (ms: number): string => new Date(ms).toISOString();

describe("the rank is the rank at the instant the lookup began", () => {
  it("keeps the frequency lead across the seven-day boundary the clock crossed mid-walk", () => {
    // Two letters to one address just inside the window, one letter to another at the
    // instant itself: the doubled address leads on frequency for the whole lookup.
    const reader = readerOf([
      msg("first", "a@x.test", inside),
      msg("second", "a@x.test", inside),
      msg("third", "b@x.test", at(T)),
    ]);
    const clock = vi.spyOn(Date, "now").mockReturnValueOnce(T).mockReturnValue(T + 2);
    try {
      const book = addressBook(reader);
      expect(book.map((e) => e.address)).toEqual(["a@x.test", "b@x.test"]);
      expect(clock).toHaveBeenCalledTimes(1);
    } finally {
      clock.mockRestore();
    }
  });

  it("at a fixed later moment the fresher letter leads, whichever order the inputs came in", () => {
    // Two milliseconds past the boundary both score the same: the single fresh letter
    // wins on recency, and the order must not depend on which address the walk met first.
    const clock = vi.spyOn(Date, "now").mockReturnValue(T + 2);
    try {
      const book = addressBook(
        readerOf([msg("first", "a@x.test", inside), msg("second", "b@x.test", at(T))]),
      );
      expect(book.map((e) => e.address)).toEqual(["b@x.test", "a@x.test"]);
      const reversed = addressBook(
        readerOf([msg("second", "b@x.test", at(T)), msg("first", "a@x.test", inside)]),
      );
      expect(reversed.map((e) => e.address)).toEqual(["b@x.test", "a@x.test"]);
    } finally {
      clock.mockRestore();
    }
  });
});