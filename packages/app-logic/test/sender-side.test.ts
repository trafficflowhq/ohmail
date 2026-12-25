import type { EmailAddress, EngineMessage } from "@ohmail/wire";
import type { SearchHit } from "@ohmail/client-engine";
import { describe, expect, it } from "vitest";
import { applyNarrowing } from "../src/search/narrowing.js";
import { dayBounds, NO_NARROWING } from "../src/search/question.js";

/**
 * NARROWING BY A PERSON PAYS ONLY FOR THE SIDE ASKED: a question on the sender's side answers from the sender
 * alone, the receiving side stops at its first recipient hit, and neither opens a list it does not need. The
 * answers stay what the eager comparisons gave — the same rows in the same order, the open row and the days
 * untouched. Work is counted, never timed.
 */

const TARGET = "a@example.test";
const OTHER = "someone-else@example.test";
/** The same address written with capitals: still the same person. */
const MIXED = "A@Example.Test";
const MARKED = TARGET.toUpperCase();
const ROWS = 5000;
const TEN = Array(10).fill(OTHER) as string[];
const NINE = Array(9).fill(OTHER) as string[];

const hitsOf = (rows: readonly EngineMessage[]): readonly SearchHit[] =>
  rows.map((message) => ({ message, score: 0, matches: [] }));

/** How often each recipient list and each recipient address was read while the rows were narrowed. */
interface RecipientReads {
  toList: number;
  ccList: number;
  addresses: number;
}

function countedRows(recipients: () => { to: string[]; cc: string[] }): {
  rows: EngineMessage[];
  reads: RecipientReads;
} {
  const reads: RecipientReads = { toList: 0, ccList: 0, addresses: 0 };
  const rows: EngineMessage[] = [];
  for (let index = 0; index < ROWS; index++) {
    const { to, cc } = recipients();
    const recipientOf = (value: string): EmailAddress => ({
      name: null,
      get address(): string {
        reads.addresses += 1;
        return value;
      },
    });
    const toList = to.map(recipientOf);
    const ccList = cc.map(recipientOf);
    rows.push({
      id: `row-${index}`,
      from: { name: null, address: TARGET },
      get to(): EmailAddress[] {
        reads.toList += 1;
        return toList;
      },
      get cc(): EmailAddress[] {
        reads.ccList += 1;
        return ccList;
      },
      unread: true,
    } as unknown as EngineMessage);
  }
  return { rows, reads };
}

describe("typing a sender name while a person narrows", () => {
  it("the sender's side answers from the sender alone and reads no recipient", () => {
    const { rows, reads } = countedRows(() => ({ to: TEN, cc: TEN }));
    const kept = applyNarrowing(hitsOf(rows), {
      ...NO_NARROWING,
      person: { address: TARGET, name: null, dir: "from" },
    });
    expect(kept.map((hit) => hit.message.id)).toEqual(rows.map((row) => row.id));
    expect(reads.addresses).toBe(0);
    expect(reads.toList).toBe(0);
    expect(reads.ccList).toBe(0);
  });

  it("either side answers the sender without opening a list", () => {
    const { rows, reads } = countedRows(() => ({ to: TEN, cc: TEN }));
    const kept = applyNarrowing(hitsOf(rows), {
      ...NO_NARROWING,
      person: { address: TARGET, name: null, dir: "any" },
    });
    expect(kept.map((hit) => hit.message.id)).toEqual(rows.map((row) => row.id));
    expect(reads.addresses).toBe(0);
    expect(reads.toList).toBe(0);
    expect(reads.ccList).toBe(0);
  });

  it("the receiving side stops at its first hit and never opens the cc", () => {
    const { rows, reads } = countedRows(() => ({ to: [MIXED, ...NINE], cc: TEN }));
    const kept = applyNarrowing(hitsOf(rows), {
      ...NO_NARROWING,
      person: { address: TARGET, name: null, dir: "to" },
    });
    expect(kept.map((hit) => hit.message.id)).toEqual(rows.map((row) => row.id));
    expect(reads.ccList).toBe(0);
  });
});

/** The drawn batch and the open row, then the eager comparison the answers must still match. */
describe("drawn rows", () => {
  const SEED = 127;
  let state = SEED;
  let step = 0;

  /** The drawn step's choice among limit values, seeded and repeatable. */
  const draw = (limit: number): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    step += 1;
    return Math.floor((state / 4294967296) * limit);
  };

  function drawnRow(): EngineMessage {
    const pattern = draw(6);
    const target: EmailAddress = { name: null, address: TARGET };
    const other: EmailAddress = { name: null, address: OTHER };
    const marked: EmailAddress = { name: null, address: MARKED };
    const mixed: EmailAddress = { name: null, address: MIXED };
    const base = { id: `drawn-${step}`, unread: step % 2 === 0 };
    switch (pattern) {
      case 0:
        return { ...base, from: marked, to: [], cc: [] } as unknown as EngineMessage;
      case 1:
        return { ...base, from: target, to: [other], cc: [] } as unknown as EngineMessage;
      case 2:
        return { ...base, from: other, to: [target], cc: [other] } as unknown as EngineMessage;
      case 3:
        // The person named twice on the same list.
        return { ...base, from: other, to: [other, target, marked], cc: [] } as unknown as EngineMessage;
      case 4:
        return { ...base, from: mixed, to: [marked], cc: [other] } as unknown as EngineMessage;
      default:
        return { ...base, from: other, to: [], cc: [] } as unknown as EngineMessage;
    }
  }

  /** The comparison as it was written before: both sides computed, whatever the side asked for. */
  const eagerSide = (m: EngineMessage, address: string, dir: "any" | "from" | "to"): boolean => {
    const from = m.from.address.toLowerCase() === address.toLowerCase();
    const to = [...m.to, ...m.cc].some((p) => p.address.toLowerCase() === address.toLowerCase());
    return dir === "from" ? from : dir === "to" ? to : from || to;
  };

  it("every drawn row answers as the eager comparison answered, in every direction", () => {
    const OPEN_ID = "open-row";
    const batch: EngineMessage[] = [];
    for (let i = 0; i < 24; i++) batch.push(drawnRow());
    // One read row already open: the unread filter spares it, and it sits on every side.
    batch.push({
      id: OPEN_ID,
      from: { name: null, address: TARGET },
      to: [{ name: null, address: TARGET }],
      cc: [{ name: null, address: MARKED }],
      unread: false,
    } as unknown as EngineMessage);
    const hits = hitsOf(batch);
    for (const dir of ["from", "to", "any"] as const) {
      const narrowing = { ...NO_NARROWING, person: { address: TARGET, name: null, dir }, unread: true };
      const got = applyNarrowing(hits, narrowing, OPEN_ID).map((hit) => hit.message.id);
      const want = batch
        .filter((m) => eagerSide(m, TARGET, dir) && (m.id === OPEN_ID || m.unread))
        .map((m) => m.id);
      expect(got, `seed ${SEED}, steps 1 to 24, direction ${dir}`).toEqual(want);
    }
  });

  it("the days still gate the rows once the sides are skipped", () => {
    const inside = {
      id: "inside",
      date: null,
      sortAt: dayBounds("2026-11-09")!.first,
      from: { name: null, address: TARGET },
      to: [],
      cc: [],
      unread: false,
    } as unknown as EngineMessage;
    const before = { ...inside, id: "before", sortAt: dayBounds("2026-11-08")!.first } as EngineMessage;
    const narrowing = {
      ...NO_NARROWING,
      person: { address: TARGET, name: null, dir: "from" },
      date: { from: "2026-11-09", to: "2026-11-10" },
    };
    expect(applyNarrowing(hitsOf([before, inside]), narrowing).map((hit) => hit.message.id)).toEqual([
      "inside",
    ]);
  });
});
