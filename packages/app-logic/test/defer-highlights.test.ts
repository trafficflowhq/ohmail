/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import type { OhmailEngine, SearchHit, SearchMatch } from "@ohmail/client-engine";
import type { EngineMessage } from "@ohmail/wire";
import { expect, it, vi } from "vitest";
import { NO_NARROWING } from "../src/search/question.js";
import { useResultSlots } from "../src/search/slots.js";

/**
 * The device's hits by id are only ever read while the archive walk answers. Before it does, the list draws the
 * device's paint alone, so indexing every hit id would be reads nobody looks at.
 */

const letter = (id: string): EngineMessage =>
  ({
    id,
    threadId: null,
    folder: "INBOX",
    unread: false,
    date: null,
    subject: "Fernquell",
    from: { name: null, address: "a@b.example" },
    labels: [],
  }) as unknown as EngineMessage;

const countingLetter = (id: string, counts: { count: number }): EngineMessage =>
  ({
    get id() {
      counts.count += 1;
      return id;
    },
    threadId: null,
    folder: "INBOX",
    unread: false,
    date: null,
    subject: "Fernquell",
    from: { name: null, address: "a@b.example" },
    labels: [],
  }) as unknown as EngineMessage;

const match = (token: string, term: string, fuzzy: boolean): SearchMatch => ({ token, term, fuzzy });

const state = vi.hoisted(() => ({
  result: null as { items: SearchHit[]; similar: SearchHit[]; indexing: boolean } | null,
  paint: { shown: [] as SearchHit[], shownExact: [] as SearchHit[], similarOn: false },
  ready: null as null | { tier: string; total: number; totalExact: boolean; about: null; grouped: true },
  rows: [] as EngineMessage[],
}));

vi.mock("../src/search/local-pass.js", () => ({
  useLocalPass: () => ({ result: state.result, tookMs: 1 }),
  useDevicePaint: () => state.paint,
}));
vi.mock("../src/search/store-pass.js", () => ({
  useStorePass: () => ({
    ready: state.ready,
    walker: {
      length: () => state.rows.length,
      rowAt: (slot: number) => state.rows[slot] ?? null,
      atEnd: () => true,
      atBound: () => false,
    },
    available: true,
    askedText: { current: { text: "fernquell", filters: undefined } },
    passState: "ready",
    cause: null,
  }),
}));

function render() {
  return renderHook(() =>
    useResultSlots(
      {
        engine: { storePageRow: (m: EngineMessage) => m } as unknown as OhmailEngine,
        openId: null,
        openResult: null,
      },
      "fernquell",
      "date_desc",
      [],
      { narrowing: NO_NARROWING, isNarrowed: false, storeFilters: undefined } as Parameters<
        typeof useResultSlots
      >[4],
    ),
  );
}

// The plan's draws: seed and the linear step, recorded so a failure names the draw that produced it.
let seed = 127;
let step = 0;
const draws: { step: number; seed: number; what: string }[] = [];

function draw<T>(pool: T[], what: (value: T) => string): T {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  step += 1;
  const value = pool[Math.floor((seed / 4294967296) * pool.length)];
  if (value === undefined) throw new Error(`the draw found nothing in the pool at step ${step}`);
  draws.push({ step, seed, what: what(value) });
  return value;
}

const atFailure = (message: string) => `${message} — draws so far: ${JSON.stringify(draws)}`;

it("while the archive has not answered, the hidden device hits are not read", () => {
  const counts = { count: 0 };
  const first = letter("first");
  const firstHit: SearchHit = { message: first, score: 50, matches: [match("fern", "fernquell", false)] };
  const hits: SearchHit[] = [firstHit];
  for (let i = 1; i < 5000; i++) {
    hits.push({
      message: countingLetter(`hidden-${i}`, counts),
      score: 5000 - i,
      matches: [match(`wort-${i}`, `wort-${i}`, false)],
    });
  }
  state.result = { items: hits, similar: [], indexing: false };
  state.paint = { shown: [firstHit], shownExact: [firstHit], similarOn: false };
  state.ready = null;
  state.rows = [];
  const { result, rerender } = render();

  // The paint alone is drawn: only the painted message may be read, the rest stays unread.
  expect(counts.count).toBe(0);
  expect(result.current.hitAt(0)).toBe(firstHit);
  expect(result.current.slotAt(0)).toEqual({ kind: "hit", hit: firstHit, similar: false });
  expect(result.current.slotAt(1)).toEqual({ kind: "owed" });

  // The archive answers with the last device id: its row keeps the device's matches.
  const lastRow = letter("hidden-4999");
  state.rows = [lastRow];
  state.ready = { tier: "exact", total: 1, totalExact: true, about: null, grouped: true };
  rerender();
  expect(result.current.hitAt(0)).toEqual({
    message: lastRow,
    score: 0,
    matches: hits[hits.length - 1].matches,
  });
  expect(result.current.slotAt(0)).toEqual({
    kind: "hit",
    hit: { message: lastRow, score: 0, matches: hits[hits.length - 1].matches },
    similar: false,
  });
});

it("archive rows carry the last device matches for their id, and back and forth keeps them", () => {
  const variants: SearchMatch[][] = [
    [match("fern", "fernquell", false)],
    [match("quel", "fernquelle", true)],
    [match("fern", "fernquell", false), match("quel", "fernquelle", true)],
  ];
  const pool = [
    ...["pool-eins", "pool-zwei", "pool-drei", "pool-vier"].map((id) => ({ id, tier: "exact" })),
    ...["pool-fuenf", "pool-sechs"].map((id) => ({ id, tier: "overlap" })),
    ...["pool-sieben", "pool-acht", "pool-neun", "pool-zehn"].map((id) => ({ id, tier: "similarity" })),
    ...["pool-elf", "pool-zwoelf", "pool-drei-zehn"].map((id) => ({ id, tier: "missing" })),
  ];
  const remaining = [...pool];
  const chosen: { id: string; tier: string }[] = [];
  for (let k = 0; k < 10; k++) {
    const entry = draw(remaining, (e) => e.id);
    remaining.splice(remaining.indexOf(entry), 1);
    chosen.push(entry);
  }
  const items: SearchHit[] = [];
  const similar: SearchHit[] = [];
  for (const entry of chosen) {
    const variant = draw(variants, (v) => variants.indexOf(v).toString());
    const index = variants.indexOf(variant);
    if (entry.tier === "exact" || entry.tier === "overlap") {
      // An id on both tiers takes the later hit, so the two copies carry different matches.
      items.push({
        message: letter(entry.id),
        score: 10,
        matches: variants[entry.tier === "overlap" ? (index + 1) % variants.length : index],
      });
    }
    if (entry.tier === "overlap" || entry.tier === "similarity") {
      similar.push({ message: letter(entry.id), score: 5, matches: variant });
    }
  }
  const rows = chosen.map((entry) => letter(entry.id));
  const expectedMatches = (id: string): SearchMatch[] => {
    let last: SearchMatch[] = [];
    for (const hit of [...items, ...similar]) if (hit.message.id === id) last = hit.matches;
    return last;
  };
  const wanted = (i: number) => ({
    kind: "hit",
    hit: { message: rows[i], score: 0, matches: expectedMatches(rows[i].id) },
    similar: false,
  });

  state.result = { items, similar, indexing: false };
  state.paint = { shown: [], shownExact: [], similarOn: false };
  state.rows = rows;
  state.ready = { tier: "exact", total: rows.length, totalExact: true, about: null, grouped: true };
  const { result, rerender } = render();
  for (let i = 0; i < rows.length; i++) {
    expect(result.current.slotAt(i), atFailure(`slot ${i} of the archive`)).toEqual(wanted(i));
  }

  // Back to the device with a replaced result: the paint decides the one shown row again.
  const deviceHit = items[0];
  state.ready = null;
  state.paint = { shown: [deviceHit], shownExact: [deviceHit], similarOn: false };
  state.result = { items: [...items], similar: [...similar], indexing: false };
  rerender();
  expect(result.current.hitAt(0), atFailure("the device row after the flip")).toBe(deviceHit);
  expect(result.current.slotAt(0), atFailure("the device slot after the flip")).toEqual({
    kind: "hit",
    hit: deviceHit,
    similar: false,
  });

  // The archive again, on the replaced result: every slot keeps its answer.
  const spots = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
  const checked: number[] = [];
  for (let k = 0; k < 4; k++) {
    const spot = draw(
      spots.filter((s) => !checked.includes(s)),
      (s) => `slot ${s}`,
    );
    checked.push(spot);
  }
  state.ready = { tier: "exact", total: rows.length, totalExact: true, about: null, grouped: true };
  rerender();
  for (let i = 0; i < rows.length; i++) {
    expect(result.current.slotAt(i), atFailure(`restored slot ${i}`)).toEqual(wanted(i));
  }
  for (const spot of checked) {
    expect(result.current.hitAt(spot), atFailure(`restored hit ${spot}`)).toEqual({
      message: rows[spot],
      score: 0,
      matches: expectedMatches(rows[spot].id),
    });
  }
  expect(draws.length).toBe(24);
});
